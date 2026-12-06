import { batteryFromStatus } from "./battery";
import { connectionFromStatus } from "./connection";
import { selectRecordingDevices } from "./selection";
import type { Host, PluginModule, Tone, ViewNode } from "@codeterm/plugin-sdk";

interface LarkTrayAction {
  id: string;
  label: string;
  tone?: Tone;
}

interface LarkTrayMetric {
  label: string;
  value: string;
}

interface LarkTrayItem {
  id: string;
  title: string;
  detail: string;
  tone: Tone;
  actions: LarkTrayAction[];
}

interface LarkTrayStatus {
  visible: boolean;
  badge: string;
  tone: Tone;
  tooltip: string;
  title: string;
  subtitle: string;
  metrics: LarkTrayMetric[];
  items: LarkTrayItem[];
  actions: LarkTrayAction[];
}

declare const host: Host;

let lastTrayNotice: string | null = null;

function diagnostics() {
  const hostStatus = host.localRecording.status();
  const connection = connectionFromStatus(hostStatus);
  const receiverReport = connection.state === "connected" ? host.localRecording.statusReport() : null;
  return { connection, hostStatus, receiverReport, batteries: batteryFromStatus(receiverReport) };
}

function buildLarkTray(): LarkTrayStatus {
  const hostStatus = host.localRecording.status();
  const connection = connectionFromStatus(hostStatus);
  const target = host.receiverTarget.get();
  const targetTabId = target && typeof target === "object" && "tabId" in target && typeof target.tabId === "string"
    ? target.tabId
    : null;
  const ready = connection.state === "connected";
  const capturing = Boolean(ready && connection.status?.captureActive);
  const batteries = ready ? batteryFromStatus(host.localRecording.statusReport()) : [];
  const connectedBatteries = batteries.filter((battery) => battery.connected && typeof battery.percent === "number");
  const lowBattery = connectedBatteries.some((battery) => battery.percent! <= 15);

  let badge = "Off";
  let tone: Tone = "muted";
  if (capturing) {
    badge = "REC";
    tone = "danger";
  } else if (ready) {
    badge = connectedBatteries.length
      ? connectedBatteries.map((battery) => `${battery.percent}%`).join(" · ")
      : "Ready";
    tone = lowBattery ? "warn" : "ok";
  } else if (connection.state === "disabled") {
    badge = "Off";
    tone = "muted";
  } else if (connection.state === "error" || connection.state === "unsupported") {
    badge = "Error";
    tone = "danger";
  } else {
    badge = "Setup";
    tone = "warn";
  }

  const batterySummary = connectedBatteries.length
    ? connectedBatteries.map((battery) => `Mic ${battery.slot}: ${battery.percent}%`).join(" · ")
    : ready
      ? "No battery report"
      : "Disconnected";

  const tooltipParts = [
    `LARK M2: ${capturing ? "Recording" : connection.label}`,
    connectedBatteries.length ? batterySummary : connection.detail,
    targetTabId ? `Target: ${targetTabId}` : "Target: General Agent",
  ];

  const metrics: LarkTrayMetric[] = [
    { label: "Status", value: capturing ? "Recording" : connection.label },
    { label: "Audio", value: capturing ? "Capture active" : ready ? "Standby" : "Inactive" },
    { label: "Target", value: targetTabId ? `Tab ${targetTabId}` : "General Agent" },
  ];
  if (ready) {
    metrics.push({ label: "Battery", value: batterySummary });
  }

  const items: LarkTrayItem[] = [];
  if (batteries.length > 0) {
    for (let i = 0; i < batteries.length; i += 1) {
      const battery = batteries[i];
      items.push({
        id: `mic-${battery.slot}`,
        title: `Microphone ${battery.slot}`,
        detail: battery.connected
          ? `${battery.percent}% battery${capturing ? " · Recording" : " · Connected"}`
          : "Disconnected",
        tone: !battery.connected ? "muted" : battery.percent! <= 15 ? "warn" : "ok",
        actions: [],
      });
    }
  } else {
    items.push({
      id: "receiver",
      title: connection.label,
      detail: connection.detail,
      tone,
      actions: [],
    });
  }

  const actions: LarkTrayAction[] = [];
  if (connection.status?.granted) {
    actions.push(
      connection.status.enabled
        ? { id: "toggle", label: "Disable LARK", tone: "warn" }
        : { id: "toggle", label: "Enable LARK", tone: "accent" },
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
    tooltip: tooltipParts.join(" · "),
    title: "LARK M2",
    subtitle: lastTrayNotice || (capturing ? "Voice capture active." : `${connection.label} — ${connection.detail}`),
    metrics,
    items,
    actions,
  };
}

function handleLarkTrayAction(actionId: string): LarkTrayStatus {
  const action = String(actionId || "").trim();
  if (action === "refresh") {
    lastTrayNotice = null;
    return buildLarkTray();
  }
  if (action === "toggle" || action === "enable" || action === "disable") {
    const current = connectionFromStatus(host.localRecording.status());
    const desired = action === "toggle" ? !Boolean(current.status?.enabled) : action === "enable";
    try {
      host.localRecording.setEnabled(desired);
      lastTrayNotice = desired ? "LARK enabled." : "LARK disabled.";
    } catch (error) {
      lastTrayNotice = String(error);
    }
    return buildLarkTray();
  }
  if (action === "clear-target") {
    try {
      host.receiverTarget.clear();
      lastTrayNotice = "Receiver target reset to General Agent.";
    } catch (error) {
      lastTrayNotice = String(error);
    }
    return buildLarkTray();
  }
  lastTrayNotice = `Unsupported action: ${action}`;
  return buildLarkTray();
}

const plugin: Pick<PluginModule, "viewCall" | "statusBubble" | "renderGlance" | "onAgentCommand"> & {
  trayStatus(): LarkTrayStatus;
  trayAction(actionId: string, itemId?: string): LarkTrayStatus;
} = {
  renderGlance() {
    const status = host.localRecording.status();
    const connection = connectionFromStatus(status);
    const ready = connection.state === "connected";
    const nodes: ViewNode[] = [
      { kind: "keyVal", key: "Recording button", value: connection.label, style: { tone: ready ? "ok" : "muted" } },
      { kind: "text", text: connection.detail },
    ];
    const batteries = ready ? batteryFromStatus(host.localRecording.statusReport()) : [];
    if (!batteries.length) nodes.push({ kind: "keyVal", key: "Battery", value: ready ? "No valid receiver report" : "Connect receiver first", style: { tone: "muted" } });
    for (const battery of batteries) nodes.push({ kind: "keyVal", key: `Microphone ${battery.slot}`, value: battery.connected ? `${battery.percent}%` : "Disconnected", style: { tone: !battery.connected ? "muted" : battery.percent! <= 15 ? "warn" : "ok" } });
    return { title: "LARK M2", nodes };
  },
  statusBubble(ctx) {
    const target = host.receiverTarget.get();
    const status = host.localRecording.status();
    if (!target || !("tabId" in target) || target.tabId !== ctx.tabId || !status || "error" in status || !status.granted || !status.enabled || !status.available) return null;
    const batteries = batteryFromStatus(host.localRecording.statusReport()).filter(battery => battery.connected);
    if (!batteries.length) return null;
    return {
      label: `LARK ${batteries.map(battery => `${battery.percent}%`).join(" · ")}`,
      tone: batteries.some(battery => battery.percent! <= 15) ? "warn" : "accent",
      icon: "battery",
      tooltip: batteries.map(battery => `Microphone ${battery.slot}: ${battery.percent}%`).join(", "),
      action: "openPanel:view:lark",
    };
  },
  trayStatus() {
    return buildLarkTray();
  },
  trayAction(actionId) {
    return handleLarkTrayAction(actionId);
  },
  onAgentCommand(ctx) {
    if (ctx.args.length) return { error: "LARK diagnostic commands take no arguments." };
    if (ctx.verb === "status") return { result: JSON.stringify(connectionFromStatus(host.localRecording.status())) };
    if (ctx.verb === "diagnostics") return { result: JSON.stringify(diagnostics()) };
    if (ctx.verb === "help") return { result: "Read-only verbs: status, diagnostics. Run codeterm plugin get lark first; settings show Refresh status, Enable LARK, Disable LARK, Show diagnostics. Device selection is host-owned and may have no picker when no receiver is offered." };
    return { error: "unsupported_lark_command" };
  },
  viewCall(method, args) {
    if (method === "selectRecordingDevices") return selectRecordingDevices(args);
    if (method === "connection") return connectionFromStatus(host.localRecording.status());
    if (method === "diagnostics") return diagnostics();
    if (method === "battery") return batteryFromStatus(host.localRecording.statusReport());
    if (method === "status") return host.localRecording.status();
    if (method === "enable") return host.localRecording.setEnabled(true);
    if (method === "disable") return host.localRecording.setEnabled(false);
    if (method === "receiverTarget") return host.receiverTarget.get();
    if (method === "resetReceiverTarget") return host.receiverTarget.clear();
    return { error: "unsupported_lark_action" };
  },
};

export default plugin;
