"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// lark/src/plugin.ts
var plugin_exports = {};
__export(plugin_exports, {
  default: () => plugin_default
});
module.exports = __toCommonJS(plugin_exports);

// lark/src/battery.ts
function batteryFromStatus(report) {
  if (!Array.isArray(report) || report.length !== 64 || report.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) return [];
  if ([85, 187, 221, 16, 128].some((byte, i) => report[i] !== byte)) return [];
  const length = report[5] * 256 + report[6];
  if (length < 4 || length > 56 || report[7] > 1 || report[8] > 1 || report[9] > 100 || report[10] > 100) return [];
  return [0, 1].map((i) => ({ slot: i + 1, connected: report[7 + i] === 1, percent: report[7 + i] === 1 ? report[9 + i] : null }));
}

// lark/src/connection.ts
function connectionFromStatus(value) {
  const result = (state, label, detail, status2 = null) => ({ state, label, detail, status: status2 });
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return result("unknown", "Status unknown", "The host has not returned recording status. Refresh to check again.");
  }
  if ("error" in value && typeof value.error === "string") {
    if (value.error === "local_recording_not_granted" || value.error === "local_recording_grant_required") {
      return result("needs_permission", "Needs permission", "Grant local recording in Domios plugin permissions.");
    }
    if (value.error === "local_recording_unsupported") {
      return result("unsupported", "Unsupported host", value.error);
    }
    return result("error", "Host error", value.error);
  }
  if (!["granted", "enabled", "devicesSelected", "available", "captureActive"].every((key) => key in value && typeof value[key] === "boolean")) {
    return result("unknown", "Status unknown", "The host returned incomplete recording status.");
  }
  const status = value;
  if (!status.granted) return result("needs_permission", "Needs permission", "Grant local recording in Domios plugin permissions.", status);
  if (!status.enabled) return result("disabled", "Disabled", "Enable LARK to connect the recording button.", status);
  if (!status.devicesSelected) return result("needs_selection", "Choose devices", "The host has no receiver and microphone selection. Enable LARK and choose both in the recording device picker.", status);
  if (!status.available) return result("not_found", "Not connected", "The selected receiver is unavailable. Check its USB connection, then enable LARK again. The host does not report the transport failure reason.", status);
  return result("connected", "Connected", status.captureActive ? "Voice capture active." : "Double-press the transmitter button to start recording.", status);
}

// lark/src/selection.ts
function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function selectRecordingDevices(value) {
  const request = record(value);
  if (!request || !Array.isArray(request.inputs) || request.inputs.length !== 1 || !Array.isArray(request.microphones) || request.microphones.length > 64) return null;
  const input = record(request.inputs[0]);
  if (!input || typeof input.inputId !== "string" || !input.inputId || input.collectionId !== "Col01") return null;
  const microphones = request.microphones.map(record).filter((microphone) => microphone && typeof microphone.deviceId === "string" && microphone.deviceId && microphone.deviceId !== "default" && microphone.deviceId !== "communications" && typeof microphone.label === "string" && /\bwireless microphone\b/i.test(microphone.label));
  if (microphones.length !== 1) return null;
  return {
    inputId: input.inputId,
    collectionId: input.collectionId,
    microphoneId: microphones[0].deviceId
  };
}

// ../codeterm/codeterm-worktrees/pl-7lsisa-task-s5iucl-163f927f/packages/plugin-sdk/src/ioPrograms.ts
function* ioValue(request) {
  return yield request;
}
function defineProviderIo(source, io) {
  const exports = { ...source };
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (typeof value !== "function") continue;
    exports[key] = function(...args) {
      const result = value.apply(source, args);
      return result && typeof result.next === "function" ? io().run(result) : result;
    };
  }
  return exports;
}

// lark/src/plugin.ts
var lastTrayNotice = null;
function* diagnostics() {
  const hostStatus = yield* ioValue({ op: "localRecordingStatus" });
  const connection = connectionFromStatus(hostStatus);
  const receiverReport = connection.state === "connected" ? yield* ioValue({ op: "receiverStatusReport" }) : null;
  return { connection, hostStatus, receiverReport, batteries: batteryFromStatus(receiverReport) };
}
function* buildLarkTray() {
  const hostStatus = yield* ioValue({ op: "localRecordingStatus" });
  const connection = connectionFromStatus(hostStatus);
  const target = yield* ioValue({ op: "receiverTarget" });
  const targetTabId = target && typeof target === "object" && "tabId" in target && typeof target.tabId === "string" ? target.tabId : null;
  const ready = connection.state === "connected";
  const capturing = Boolean(ready && connection.status?.captureActive);
  const batteries = ready ? batteryFromStatus(yield* ioValue({ op: "receiverStatusReport" })) : [];
  const connectedBatteries = batteries.filter((battery) => battery.connected && typeof battery.percent === "number");
  const lowBattery = connectedBatteries.some((battery) => battery.percent <= 15);
  let badge = "Off";
  let tone = "muted";
  if (capturing) {
    badge = "REC";
    tone = "danger";
  } else if (ready) {
    badge = connectedBatteries.length ? connectedBatteries.map((battery) => `${battery.percent}%`).join(" \xB7 ") : "Ready";
    tone = lowBattery ? "warn" : "ok";
  } else if (connection.state === "disabled") {
    badge = "Off";
    tone = "muted";
  } else if (connection.state === "not_found") {
    badge = "";
    tone = "muted";
  } else if (connection.state === "error" || connection.state === "unsupported") {
    badge = "Error";
    tone = "danger";
  } else {
    badge = "Setup";
    tone = "warn";
  }
  const batterySummary = connectedBatteries.length ? connectedBatteries.map((battery) => `Mic ${battery.slot}: ${battery.percent}%`).join(" \xB7 ") : ready ? "No battery report" : "Disconnected";
  const tooltipParts = [
    `LARK M2: ${capturing ? "Recording" : connection.label}`,
    connectedBatteries.length ? batterySummary : connection.detail,
    targetTabId ? `Connected to: ${targetTabId}` : "Connected to: General Agent"
  ];
  const metrics = [
    { label: "Status", value: capturing ? "Recording" : connection.label },
    { label: "Audio", value: capturing ? "Capture active" : ready ? "Standby" : "Inactive" },
    { label: "Connected to", value: targetTabId ? `Tab ${targetTabId}` : "General Agent" }
  ];
  if (ready) {
    metrics.push({ label: "Battery", value: batterySummary });
  }
  const items = [];
  if (batteries.length > 0) {
    for (let i = 0; i < batteries.length; i += 1) {
      const battery = batteries[i];
      items.push({
        id: `mic-${battery.slot}`,
        title: `Microphone ${battery.slot}`,
        detail: battery.connected ? `${battery.percent}% battery${capturing ? " \xB7 Recording" : " \xB7 Connected"}` : "Disconnected",
        tone: !battery.connected ? "muted" : battery.percent <= 15 ? "warn" : "ok",
        actions: []
      });
    }
  } else {
    items.push({
      id: "receiver",
      title: connection.label,
      detail: connection.detail,
      tone,
      actions: []
    });
  }
  const actions = [];
  if (connection.status?.granted) {
    actions.push(
      connection.status.enabled ? { id: "toggle", label: "Disable LARK", tone: "warn" } : { id: "toggle", label: "Enable LARK", tone: "accent" }
    );
  }
  if (targetTabId) {
    actions.push({ id: "clear-target", label: "Reset target", tone: "default" });
  }
  actions.push({ id: "refresh", label: "Refresh", tone: "default" });
  return {
    visible: true,
    badge,
    tone,
    tooltip: tooltipParts.join(" \xB7 "),
    title: "LARK M2",
    subtitle: lastTrayNotice || (capturing ? "Voice capture active." : `${connection.label} \u2014 ${connection.detail}`),
    metrics,
    items,
    actions
  };
}
function* handleLarkTrayAction(actionId) {
  const action = String(actionId || "").trim();
  if (action === "refresh") {
    lastTrayNotice = null;
    return yield* buildLarkTray();
  }
  if (action === "toggle" || action === "enable" || action === "disable") {
    const current = connectionFromStatus(yield* ioValue({ op: "localRecordingStatus" }));
    const desired = action === "toggle" ? !Boolean(current.status?.enabled) : action === "enable";
    try {
      yield* ioValue({ op: "localRecordingSetEnabled", enabled: desired });
      lastTrayNotice = desired ? "LARK enabled." : "LARK disabled.";
    } catch (error) {
      lastTrayNotice = String(error);
    }
    return yield* buildLarkTray();
  }
  if (action === "clear-target") {
    try {
      yield* ioValue({ op: "receiverTargetClear" });
      lastTrayNotice = "Receiver target reset to General Agent.";
    } catch (error) {
      lastTrayNotice = String(error);
    }
    return yield* buildLarkTray();
  }
  lastTrayNotice = `Unsupported action: ${action}`;
  return yield* buildLarkTray();
}
var plugin = {
  *renderGlance() {
    const status = yield* ioValue({ op: "localRecordingStatus" });
    const connection = connectionFromStatus(status);
    const ready = connection.state === "connected";
    const nodes = [
      { kind: "keyVal", key: "Recording button", value: connection.label, style: { tone: ready ? "ok" : "muted" } },
      { kind: "text", text: connection.detail }
    ];
    const batteries = ready ? batteryFromStatus(yield* ioValue({ op: "receiverStatusReport" })) : [];
    if (!batteries.length) nodes.push({ kind: "keyVal", key: "Battery", value: ready ? "No valid receiver report" : "Connect receiver first", style: { tone: "muted" } });
    for (let i = 0; i < batteries.length; i += 1) {
      const battery = batteries[i];
      nodes.push({ kind: "keyVal", key: `Microphone ${battery.slot}`, value: battery.connected ? `${battery.percent}%` : "Disconnected", style: { tone: !battery.connected ? "muted" : battery.percent <= 15 ? "warn" : "ok" } });
    }
    return { title: "LARK M2", nodes };
  },
  *statusBubble(ctx) {
    const target = yield* ioValue({ op: "receiverTarget" });
    const status = yield* ioValue({ op: "localRecordingStatus" });
    const connection = connectionFromStatus(status);
    if (!target || typeof target !== "object" || !("tabId" in target) || target.tabId !== ctx.tabId || connection.state !== "connected") return null;
    const batteries = batteryFromStatus(yield* ioValue({ op: "receiverStatusReport" })).filter((battery) => battery.connected);
    if (!batteries.length) return null;
    return {
      label: `LARK ${batteries.map((battery) => `${battery.percent}%`).join(" \xB7 ")}`,
      tone: batteries.some((battery) => battery.percent <= 15) ? "warn" : "accent",
      icon: "battery",
      tooltip: batteries.map((battery) => `Microphone ${battery.slot}: ${battery.percent}%`).join(", "),
      action: "openPanel:view:lark"
    };
  },
  *trayStatus() {
    return yield* buildLarkTray();
  },
  *trayAction(actionId, _itemId) {
    return yield* handleLarkTrayAction(actionId);
  },
  *onAgentCommand(ctx) {
    if (ctx.args.length) return { error: "LARK diagnostic commands take no arguments." };
    if (ctx.verb === "status") return { result: JSON.stringify(connectionFromStatus(yield* ioValue({ op: "localRecordingStatus" }))) };
    if (ctx.verb === "diagnostics") return { result: JSON.stringify(yield* diagnostics()) };
    if (ctx.verb === "help") return { result: "Read-only verbs: status, diagnostics. Run codeterm plugin get lark first; settings show Refresh status, Enable LARK, Disable LARK, Show diagnostics. Device selection is host-owned and may have no picker when no receiver is offered." };
    return { error: "unsupported_lark_command" };
  },
  *viewCall(method, args) {
    if (method === "selectRecordingDevices") return selectRecordingDevices(args);
    if (method === "connection") return connectionFromStatus(yield* ioValue({ op: "localRecordingStatus" }));
    if (method === "diagnostics") return yield* diagnostics();
    if (method === "battery") return batteryFromStatus(yield* ioValue({ op: "receiverStatusReport" }));
    if (method === "status") return yield* ioValue({ op: "localRecordingStatus" });
    if (method === "enable") return yield* ioValue({ op: "localRecordingSetEnabled", enabled: true });
    if (method === "disable") return yield* ioValue({ op: "localRecordingSetEnabled", enabled: false });
    if (method === "receiverTarget") return yield* ioValue({ op: "receiverTarget" });
    if (method === "resetReceiverTarget") return yield* ioValue({ op: "receiverTargetClear" });
    return { error: "unsupported_lark_action" };
  }
};
var exported = defineProviderIo(plugin, () => host.io);
var plugin_default = exported;
