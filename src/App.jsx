import { useEffect, useRef, useState } from "react";
import mqtt from "mqtt";
import {
  Activity,
  AlertTriangle,
  Battery,
  BatteryLow,
  Clock,
  Cloud,
  Droplets,
  Filter,
  FlaskConical,
  Gauge,
  HeartPulse,
  Info,
  LayoutDashboard,
  ListChecks,
  Menu,
  Play,
  Plug,
  Radio,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Thermometer,
  Wifi,
  WifiOff,
  Wind,
  X,
} from "lucide-react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import "./App.css";

/* ---------- MQTT configuration ---------- */

// The browser connects using MQTT over secure WebSockets (WSS). The device
// publisher must use the same broker and topic with a transport it supports.
const MQTT_URL =
  import.meta.env.VITE_MQTT_URL || "wss://mqtt-dashboard.com:8884/mqtt";
const MQTT_TOPIC =
  import.meta.env.VITE_MQTT_TOPIC || "ventiguard/demo01/telemetry";

// Vite embeds VITE_* values in the browser bundle. Treat configured broker
// credentials as public demo credentials, never as secrets.
const MQTT_USERNAME = import.meta.env.VITE_MQTT_USERNAME || "";
const MQTT_PASSWORD = import.meta.env.VITE_MQTT_PASSWORD || "";

const STALE_AFTER_MS = 5000; // no message for this long => telemetry is stale
const LIVE_RANGE = { min: 0, max: 4095 }; // raw 12-bit ADC counts from the ESP32
const LIVE_UNIT = "counts";
const MAX_PAYLOAD_CHARS = 1024;
const MALFORMED_EVENT_GAP_MS = 3000;

/* ---------- Fault bits and battery limits (match the ESP32 sketch) ---------- */

const FAULT_BITS = {
  HIGH_PRESSURE: 1,
  LOW_PRESSURE: 2,
  LOW_AIRFLOW: 4,
  MAINS_FAILURE: 8,
  LOW_BATTERY: 16,
  CRITICAL_BATTERY: 32,
  HIGH_CO2: 64,
  TEMP_EXTREME: 128,
  HIGH_HUMIDITY: 256,
  HIGH_PM25: 512,
  HIGH_VOC: 1024,
};
const PRESSURE_AIRFLOW_MASK =
  FAULT_BITS.HIGH_PRESSURE | FAULT_BITS.LOW_PRESSURE | FAULT_BITS.LOW_AIRFLOW;

const BATTERY_LOW_PERCENT = 25;
const BATTERY_CRITICAL_PERCENT = 10;

/* ---------- Dashboard constants ---------- */

const NAV_ITEMS = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "live", label: "Live Monitoring", icon: Activity },
  { id: "faults", label: "Fault Events", icon: AlertTriangle },
  { id: "settings", label: "Simulation Settings", icon: SlidersHorizontal },
];

const PAGES = {
  overview: {
    title: "Monitoring Overview",
    subtitle: "Ventilator fault monitoring dashboard",
  },
  live: {
    title: "Live Monitoring",
    subtitle: "Watch telemetry or adjust the simulated sensors",
  },
  faults: {
    title: "Fault Events",
    subtitle: "Active alerts and event history",
  },
  settings: {
    title: "Simulation Settings",
    subtitle: "Fault-detection limits and connection details",
  },
};

const PRESSURE_RANGE = { min: 0, max: 60 };
const AIRFLOW_RANGE = { min: 0, max: 100 };
const BATTERY_RANGE = { min: 0, max: 100 };
const CO2_RANGE = { min: 0, max: 5000 };
const TEMPERATURE_RANGE = { min: -10, max: 60 };
const HUMIDITY_RANGE = { min: 0, max: 100 };
const PM25_RANGE = { min: 0, max: 500 };
const VOC_RANGE = { min: 0, max: 2000 };

const DEFAULT_READINGS = {
  pressure: 20,
  airflow: 40,
  mainsPower: true,
  battery: 100,
};
const DEFAULT_ENV_READINGS = {
  co2: 600,
  temperature: 22,
  humidity: 45,
  pm25: 10,
  voc: 50,
};
const DEFAULT_THRESHOLDS = { minPressure: 5, maxPressure: 35, minAirflow: 20 };
const DEFAULT_ENV_THRESHOLDS = {
  maxCO2: 1500,
  minTemperature: 15,
  maxTemperature: 35,
  maxHumidity: 70,
  maxPM25: 35,
  maxVOC: 500,
};
const HISTORY_LIMIT = 40;
const EVENT_LIMIT = 50;

/* ---------- Helpers ---------- */

let eventSequence = 0;

function formatTime() {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function makeEvent(level, text) {
  eventSequence += 1;
  return { id: eventSequence, level, text, time: formatTime() };
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function clampPercent(value) {
  return Math.min(100, Math.max(0, value));
}

function evaluateFaults(pressure, airflow, limits) {
  const faults = [];

  if (pressure < limits.minPressure) {
    faults.push({
      code: "LOW_PRESSURE",
      sensor: "pressure",
      severity: "critical",
      title: "Low airway pressure",
      message: `${pressure} cmH₂O is below the ${limits.minPressure} cmH₂O minimum.`,
      note: "Educational note: this pattern can resemble a circuit leak or disconnection.",
    });
  }

  if (pressure > limits.maxPressure) {
    faults.push({
      code: "HIGH_PRESSURE",
      sensor: "pressure",
      severity: "critical",
      title: "High airway pressure",
      message: `${pressure} cmH₂O is above the ${limits.maxPressure} cmH₂O maximum.`,
      note: "Educational note: this pattern can resemble a blockage or a kinked tube.",
    });
  }

  if (airflow < limits.minAirflow) {
    faults.push({
      code: "LOW_AIRFLOW",
      sensor: "airflow",
      severity: "warning",
      title: "Low airflow",
      message: `${airflow} L/min is below the ${limits.minAirflow} L/min minimum.`,
      note: "Educational note: this pattern can resemble an obstruction or a weak air supply.",
    });
  }

  return faults;
}

/** Simulated power and battery faults. Independent of the pressure/airflow checks. */
function evaluatePowerFaults(mainsPower, battery) {
  const faults = [];

  if (!mainsPower) {
    faults.push({
      code: "MAINS_FAILURE",
      sensor: "power",
      severity: "critical",
      title: "Mains power failure",
      message: "Mains power is unavailable in the simulation.",
      note: "Educational note: the backup battery is the only power source while mains is down.",
    });
  }

  if (battery < BATTERY_CRITICAL_PERCENT) {
    faults.push({
      code: "BATTERY_CRITICAL",
      sensor: "battery",
      severity: "critical",
      title: "Critically low backup battery",
      message: `${battery}% is below the ${BATTERY_CRITICAL_PERCENT}% critical limit.`,
      note: "Educational note: this simulates the ESP32 power-monitoring logic, not a clinical alarm.",
    });
  } else if (battery < BATTERY_LOW_PERCENT) {
    faults.push({
      code: "BATTERY_LOW",
      sensor: "battery",
      severity: "warning",
      title: "Low backup battery",
      message: `${battery}% is below the ${BATTERY_LOW_PERCENT}% low limit.`,
      note: "Educational note: this simulates the ESP32 power-monitoring logic, not a clinical alarm.",
    });
  }

  return faults;
}

/**
 * Simulated environmental faults (CO2, temperature, humidity, PM2.5, VOC).
 * Kept entirely independent of the pressure/airflow and power/battery checks
 * above so an environmental reading can never mask or clear those faults.
 */
function evaluateEnvironmentFaults(co2, temperature, humidity, pm25, voc, limits) {
  const faults = [];

  if (isFiniteNumber(co2) && co2 > limits.maxCO2) {
    faults.push({
      code: "HIGH_CO2",
      sensor: "co2",
      severity: co2 > limits.maxCO2 * 1.5 ? "critical" : "warning",
      title: "High CO₂ concentration",
      message: `${co2} ppm is above the ${limits.maxCO2} ppm limit.`,
      note: "Educational note: elevated CO₂ can indicate poor ventilation or a rebreathing issue.",
    });
  }

  if (
    isFiniteNumber(temperature) &&
    (temperature < limits.minTemperature || temperature > limits.maxTemperature)
  ) {
    faults.push({
      code: "TEMP_EXTREME",
      sensor: "temperature",
      severity: "warning",
      title: "Temperature out of range",
      message: `${temperature}°C is outside the ${limits.minTemperature}–${limits.maxTemperature}°C range.`,
      note: "Educational note: extreme temperatures can affect sensor accuracy and patient comfort.",
    });
  }

  if (isFiniteNumber(humidity) && humidity > limits.maxHumidity) {
    faults.push({
      code: "HIGH_HUMIDITY",
      sensor: "humidity",
      severity: "warning",
      title: "High humidity",
      message: `${humidity}% RH is above the ${limits.maxHumidity}% RH limit.`,
      note: "Educational note: high humidity can promote condensation in the breathing circuit.",
    });
  }

  if (isFiniteNumber(pm25) && pm25 > limits.maxPM25) {
    faults.push({
      code: "HIGH_PM25",
      sensor: "pm25",
      severity: pm25 > limits.maxPM25 * 2 ? "critical" : "warning",
      title: "High particulate matter",
      message: `${pm25} µg/m³ is above the ${limits.maxPM25} µg/m³ limit.`,
      note: "Educational note: elevated PM2.5 can indicate filter degradation or poor air quality.",
    });
  }

  if (isFiniteNumber(voc) && voc > limits.maxVOC) {
    faults.push({
      code: "HIGH_VOC",
      sensor: "voc",
      severity: "warning",
      title: "High VOC / gas levels",
      message: `${voc} ppb is above the ${limits.maxVOC} ppb limit.`,
      note: "Educational note: elevated VOC readings can indicate off-gassing or chemical contamination.",
    });
  }

  return faults;
}

function levelFor(faults, sensor) {
  const own = faults.filter((fault) => fault.sensor === sensor);
  if (own.some((fault) => fault.severity === "critical")) return "critical";
  if (own.length > 0) return "warning";
  return undefined;
}

/** Battery state from the device's fault bits: 0 = ok, 1 = low, 2 = critical. */
function batteryRankFromFaults(faultValue) {
  if (faultValue & FAULT_BITS.CRITICAL_BATTERY) return 2;
  if (faultValue & FAULT_BITS.LOW_BATTERY) return 1;
  return 0;
}

function batteryLevelFromFaults(faultValue) {
  const rank = batteryRankFromFaults(faultValue);
  if (rank === 2) return "critical";
  if (rank === 1) return "warning";
  return undefined;
}

function getStatus(started, faults) {
  if (!started) {
    return {
      state: "ready",
      label: "SIMULATION READY",
      text: "Waiting for simulation to start",
      icon: ShieldCheck,
    };
  }
  if (faults.some((fault) => fault.severity === "critical")) {
    return {
      state: "fault",
      label: "FAULT DETECTED",
      text: `${faults.length} active ${faults.length === 1 ? "alert" : "alerts"} in the simulated readings`,
      icon: AlertTriangle,
    };
  }
  if (faults.length > 0) {
    return {
      state: "warning",
      label: "WARNING",
      text: `${faults.length} active ${faults.length === 1 ? "alert" : "alerts"} in the simulated readings`,
      icon: AlertTriangle,
    };
  }
  return {
    state: "running",
    label: "SIMULATION RUNNING",
    text: "All simulated readings are within the configured limits",
    icon: ShieldCheck,
  };
}

function getLiveStatus(conn, telemetry, reading, ageSeconds) {
  if (telemetry === "waiting") {
    if (conn.status === "disconnected") {
      return {
        state: "warning",
        label: "DISCONNECTED",
        text: "Cannot reach the MQTT broker, so no live data is available",
        icon: WifiOff,
      };
    }
    if (conn.status === "connecting") {
      return {
        state: "ready",
        label: "CONNECTING",
        text: "Connecting to the MQTT broker",
        icon: Radio,
      };
    }
    return {
      state: "ready",
      label: "WAITING FOR TELEMETRY",
      text: "Broker connected, but no message has arrived yet",
      icon: Radio,
    };
  }
  if (telemetry === "stale") {
    return {
      state: "warning",
      label: conn.status === "disconnected" ? "DISCONNECTED" : "TELEMETRY STALE",
      text: `Last message was ${ageSeconds} s ago`,
      icon: WifiOff,
    };
  }
  if (reading.faults > 0) {
    return {
      state: "fault",
      label: "FAULT REPORTED BY DEVICE",
      text: `Device reports faults = ${reading.faults} (source: ${reading.source})`,
      icon: AlertTriangle,
    };
  }
  return {
    state: "running",
    label: "LIVE TELEMETRY",
    text: `Receiving data over MQTT (source: ${reading.source})`,
    icon: Wifi,
  };
}

/**
 * Validates one MQTT payload. Returns { ok: true, data } or { ok: false, reason }.
 * Expected shape: {"pressure":4095,"airflow":2094,"faults":1,"source":"wokwi",
 *                  "mainsPower":true,"batteryPercent":87,"co2":650,
 *                  "temperature":23.5,"humidity":48,"pm25":12,"voc":80}
 * mainsPower, batteryPercent, co2, temperature, humidity, pm25 and voc are all
 * optional. Older messages without them are accepted, and the fields are
 * reported as null.
 */
function parseTelemetry(payload) {
  let text;
  try {
    text = new TextDecoder().decode(payload);
  } catch {
    return { ok: false, reason: "Could not read the message as text" };
  }

  if (text.length > MAX_PAYLOAD_CHARS) {
    return { ok: false, reason: "Message is too large" };
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: "Not valid JSON" };
  }

  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    return { ok: false, reason: "Expected a JSON object" };
  }

  const {
    pressure,
    airflow,
    faults,
    source,
    mainsPower,
    batteryPercent,
    co2,
    temperature,
    humidity,
    pm25,
    voc,
  } = json;

  if (!isFiniteNumber(pressure)) {
    return { ok: false, reason: 'Missing or non-numeric "pressure"' };
  }
  if (!isFiniteNumber(airflow)) {
    return { ok: false, reason: 'Missing or non-numeric "airflow"' };
  }
  if (
    pressure < LIVE_RANGE.min ||
    pressure > LIVE_RANGE.max ||
    airflow < LIVE_RANGE.min ||
    airflow > LIVE_RANGE.max
  ) {
    return {
      ok: false,
      reason: `Value outside the expected ${LIVE_RANGE.min}–${LIVE_RANGE.max} range`,
    };
  }

  let faultValue = 0; // a missing "faults" field is treated as no reported fault
  if (faults !== undefined) {
    if (!Number.isInteger(faults) || faults < 0) {
      return { ok: false, reason: '"faults" must be a non-negative whole number' };
    }
    faultValue = faults;
  }

  let mains = null; // null = not reported by this message
  if (mainsPower !== undefined && mainsPower !== null) {
    if (typeof mainsPower !== "boolean") {
      return { ok: false, reason: '"mainsPower" must be true or false' };
    }
    mains = mainsPower;
  }

  let battery = null; // null = not reported by this message
  if (batteryPercent !== undefined && batteryPercent !== null) {
    if (
      !Number.isInteger(batteryPercent) ||
      batteryPercent < BATTERY_RANGE.min ||
      batteryPercent > BATTERY_RANGE.max
    ) {
      return {
        ok: false,
        reason: `"batteryPercent" must be a whole number from ${BATTERY_RANGE.min} to ${BATTERY_RANGE.max}`,
      };
    }
    battery = batteryPercent;
  }

  // Environmental fields are all optional, numeric, and null when not
  // reported, so older telemetry streams keep working unchanged.
  let co2Value = null;
  if (co2 !== undefined && co2 !== null) {
    if (!isFiniteNumber(co2) || co2 < 0) {
      return { ok: false, reason: '"co2" must be a non-negative number' };
    }
    co2Value = co2;
  }

  let temperatureValue = null;
  if (temperature !== undefined && temperature !== null) {
    if (!isFiniteNumber(temperature)) {
      return { ok: false, reason: '"temperature" must be a number' };
    }
    temperatureValue = temperature;
  }

  let humidityValue = null;
  if (humidity !== undefined && humidity !== null) {
    if (!isFiniteNumber(humidity) || humidity < 0 || humidity > 100) {
      return { ok: false, reason: '"humidity" must be a number from 0 to 100' };
    }
    humidityValue = humidity;
  }

  let pm25Value = null;
  if (pm25 !== undefined && pm25 !== null) {
    if (!isFiniteNumber(pm25) || pm25 < 0) {
      return { ok: false, reason: '"pm25" must be a non-negative number' };
    }
    pm25Value = pm25;
  }

  let vocValue = null;
  if (voc !== undefined && voc !== null) {
    if (!isFiniteNumber(voc) || voc < 0) {
      return { ok: false, reason: '"voc" must be a non-negative number' };
    }
    vocValue = voc;
  }

  return {
    ok: true,
    data: {
      pressure,
      airflow,
      faults: faultValue,
      mainsPower: mains,
      batteryPercent: battery,
      co2: co2Value,
      temperature: temperatureValue,
      humidity: humidityValue,
      pm25: pm25Value,
      voc: vocValue,
      source: typeof source === "string" && source ? source.slice(0, 32) : "unknown",
    },
  };
}

function badgeClass(tone) {
  if (tone === "sim") return "badge-sim";
  if (tone === "live") return "badge-ok";
  if (tone === "warn") return "badge-warn";
  return "badge-muted";
}

/* ---------- Layout components ---------- */

function Sidebar({ activeId, onSelect, isOpen, onClose, alertCount }) {
  return (
    <>
      <div
        className={`sidebar-backdrop ${isOpen ? "is-visible" : ""}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside className={`sidebar ${isOpen ? "is-open" : ""}`}>
        <div className="sidebar-top">
          <div className="logo">
            <div className="logo-mark">
              <HeartPulse size={22} strokeWidth={2.2} />
            </div>
            <div className="logo-text">
              <span className="logo-name">VENTIGUARD</span>
              <span className="logo-tag">Fault Monitoring</span>
            </div>
          </div>
          <button
            type="button"
            className="icon-button sidebar-close"
            onClick={onClose}
            aria-label="Close navigation"
          >
            <X size={20} />
          </button>
        </div>

        <nav className="nav" aria-label="Main navigation">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={`nav-item ${activeId === id ? "is-active" : ""}`}
              onClick={() => {
                onSelect(id);
                onClose();
              }}
              aria-current={activeId === id ? "page" : undefined}
            >
              <Icon size={18} />
              <span>{label}</span>
              {id === "faults" && alertCount > 0 && (
                <span
                  className="nav-badge"
                  aria-label={`${alertCount} active alerts`}
                >
                  {alertCount}
                </span>
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-note">
            <Info size={14} />
            <span>Educational simulation only — not for clinical use.</span>
          </div>
        </div>
      </aside>
    </>
  );
}

function ConnectionPill({ conn, telemetry }) {
  let tone;
  let label;
  let sub;
  let Icon;

  if (conn.status === "connecting") {
    tone = "sky";
    label = "Connecting";
    sub = "contacting broker";
    Icon = Radio;
  } else if (conn.status === "disconnected") {
    tone = "danger";
    label = "Disconnected";
    sub = "retrying";
    Icon = WifiOff;
  } else {
    label = "Connected";
    Icon = Wifi;
    if (telemetry === "live") {
      tone = "ok";
      sub = "receiving telemetry";
    } else if (telemetry === "stale") {
      tone = "warn";
      sub = "data is stale";
    } else {
      tone = "warn";
      sub = "awaiting first message";
    }
  }

  return (
    <span className="conn-pill" data-tone={tone} role="status">
      <span className="conn-dot" />
      <Icon size={15} />
      <span className="conn-text">
        <span className="conn-prefix">MQTT</span> {label}
      </span>
      <span className="conn-sub">{sub}</span>
    </span>
  );
}

function ModeNotice({ mode, conn, telemetry, ageSeconds, source }) {
  let tone = "sim";
  let heading;
  let body;

  if (mode === "local") {
    heading = "SIMULATED DATA.";
    body =
      "Values come from the sliders in this browser. They are not readings from a Wokwi ESP32 or any real device. Live MQTT data is not used in this mode.";
  } else if (telemetry === "live") {
    tone = "live";
    heading = "LIVE WOKWI DATA.";
    body = `Received over MQTT on ${MQTT_TOPIC} (reported source: ${source}). Values are shown as published, in raw counts. Slider values are not used in this mode.`;
  } else if (telemetry === "stale") {
    tone = "warn";
    heading = "STALE TELEMETRY.";
    body = `The last message arrived ${ageSeconds} s ago${
      conn.status === "disconnected" ? " and the MQTT connection is down" : ""
    }. The values shown are the last ones received, not current readings.`;
  } else if (conn.status === "disconnected") {
    tone = "warn";
    heading = "NO LIVE DATA.";
    body =
      "The browser is not connected to the MQTT broker. Nothing is shown as live. You can switch to Local Simulation in the meantime.";
  } else if (conn.status === "connecting") {
    tone = "warn";
    heading = "CONNECTING.";
    body = "Connecting to the MQTT broker. No live data has been received yet.";
  } else {
    tone = "warn";
    heading = "WAITING FOR TELEMETRY.";
    body = `Connected to the broker. Nothing is shown as live until a valid message arrives on ${MQTT_TOPIC}.`;
  }

  return (
    <div className="sim-notice" data-tone={tone} role="note">
      <FlaskConical size={18} />
      <p>
        <strong>{heading}</strong> {body}
      </p>
    </div>
  );
}

function ModeBar({ mode, onMode, conn, telemetry, ageSeconds, source }) {
  return (
    <div className="mode-stack">
      <div className="mode-row">
        <div className="segmented" role="group" aria-label="Data source">
          <button
            type="button"
            className={`segment ${mode === "live" ? "is-active" : ""}`}
            data-mode="live"
            aria-pressed={mode === "live"}
            onClick={() => onMode("live")}
          >
            <Radio size={15} />
            Live Wokwi
          </button>
          <button
            type="button"
            className={`segment ${mode === "local" ? "is-active" : ""}`}
            data-mode="local"
            aria-pressed={mode === "local"}
            onClick={() => onMode("local")}
          >
            <FlaskConical size={15} />
            Local Simulation
          </button>
        </div>
        <ConnectionPill conn={conn} telemetry={telemetry} />
      </div>
      <ModeNotice
        mode={mode}
        conn={conn}
        telemetry={telemetry}
        ageSeconds={ageSeconds}
        source={source}
      />
    </div>
  );
}

/* ---------- Dashboard panels ---------- */

function StatusCard({ status }) {
  const Icon = status.icon;
  return (
    <section className="card status-card" data-state={status.state}>
      <div className="status-main">
        <span className="status-icon">
          <Icon size={26} />
        </span>
        <div>
          <p className="status-label">System Status</p>
          <p className="status-value">{status.label}</p>
        </div>
      </div>
      <div className="status-meta">
        <span className="status-dot" />
        <span>{status.text}</span>
      </div>
    </section>
  );
}

function SensorCard({ title, icon: Icon, unit, value, caption, level, badge, meter }) {
  const hasMeter = meter && typeof meter.percent === "number";
  let meterColor = "#2dd4bf";
  if (meter && meter.level === "critical") meterColor = "#f87171";
  else if (meter && meter.level === "warning") meterColor = "#fbbf24";

  return (
    <section className="card sensor-card" data-level={level}>
      <div className="card-header">
        <div className="card-title">
          <span className="card-icon">
            <Icon size={18} />
          </span>
          <h2>{title}</h2>
        </div>
        <span className={`badge ${badgeClass(badge.tone)}`}>{badge.text}</span>
      </div>
      <div className="sensor-value">
        <span className="sensor-number">{value}</span>
        <span className="sensor-unit">{unit}</span>
      </div>
      {hasMeter && (
        <div
          role="progressbar"
          aria-label={`${title} level`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={clampPercent(meter.percent)}
          style={{
            height: 8,
            borderRadius: 999,
            background: "rgba(148, 176, 210, 0.18)",
            overflow: "hidden",
            margin: "10px 0 6px",
          }}
        >
          <div
            style={{
              width: `${clampPercent(meter.percent)}%`,
              height: "100%",
              background: meterColor,
              borderRadius: 999,
              transition: "width 0.3s ease",
            }}
          />
        </div>
      )}
      <p className="sensor-caption">{caption}</p>
    </section>
  );
}

function SensorGrid({ cards, badge }) {
  return (
    <div className="sensor-grid">
      <SensorCard title="Airway Pressure" icon={Gauge} badge={badge} {...cards.pressure} />
      <SensorCard title="Airflow" icon={Wind} badge={badge} {...cards.airflow} />
    </div>
  );
}

function PowerGrid({ power, badge }) {
  const batteryIcon = power.batteryLevel ? BatteryLow : Battery;
  return (
    <div className="sensor-grid">
      <SensorCard
        title="Mains Power"
        icon={Plug}
        badge={badge}
        value={power.mainsValue}
        unit=""
        caption={power.mainsCaption}
        level={power.mainsLevel}
      />
      <SensorCard
        title="Backup Battery"
        icon={batteryIcon}
        badge={badge}
        value={power.batteryValue}
        unit={power.batteryUnit}
        caption={power.batteryCaption}
        level={power.batteryLevel}
        meter={{ percent: power.batteryPercent, level: power.batteryLevel }}
      />
    </div>
  );
}

/** Cards for the new environmental telemetry: CO2, temperature, humidity, PM2.5, VOC. */
function EnvGrid({ env, badge }) {
  return (
    <div className="sensor-grid">
      <SensorCard title="CO₂ Concentration" icon={Cloud} badge={badge} {...env.co2} />
      <SensorCard title="Temperature" icon={Thermometer} badge={badge} {...env.temperature} />
      <SensorCard title="Humidity" icon={Droplets} badge={badge} {...env.humidity} />
      <SensorCard
        title="Particulate Matter (PM2.5)"
        icon={Filter}
        badge={badge}
        {...env.pm25}
      />
      <SensorCard title="VOC / Gas Levels" icon={Sparkles} badge={badge} {...env.voc} />
    </div>
  );
}

const CHART_TOOLTIP_STYLE = {
  background: "#0f2038",
  border: "1px solid rgba(148, 176, 210, 0.28)",
  borderRadius: 10,
  color: "#e6f0fa",
};

function TrendsCard({ history, chart, badge, empty, onOpenLive }) {
  return (
    <section className="card trends-card">
      <div className="card-header">
        <div className="card-title">
          <span className="card-icon">
            <Activity size={18} />
          </span>
          <h2>Sensor Trends</h2>
        </div>
        <span className={`badge ${badgeClass(badge.tone)}`}>{badge.text}</span>
      </div>

      {history.length === 0 ? (
        <div className="trends-placeholder">
          <Activity size={36} />
          <p className="placeholder-title">{empty.title}</p>
          <p className="placeholder-text">{empty.text}</p>
          {onOpenLive && (
            <button type="button" className="btn btn-ghost" onClick={onOpenLive}>
              Open Live Monitoring
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="chart-wrap">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={history}
                margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
              >
                <CartesianGrid
                  stroke="rgba(148, 176, 210, 0.12)"
                  strokeDasharray="3 3"
                />
                <XAxis
                  dataKey="sample"
                  tick={{ fill: "#8aa0b8", fontSize: 12 }}
                  tickFormatter={(value) => `#${value}`}
                  stroke="rgba(148, 176, 210, 0.28)"
                  interval="preserveStartEnd"
                />
                <YAxis
                  yAxisId="pressure"
                  domain={chart.pressureDomain}
                  tick={{ fill: "#2dd4bf", fontSize: 12 }}
                  stroke="rgba(148, 176, 210, 0.28)"
                  width={44}
                />
                <YAxis
                  yAxisId="airflow"
                  orientation="right"
                  domain={chart.airflowDomain}
                  tick={{ fill: "#60a5fa", fontSize: 12 }}
                  stroke="rgba(148, 176, 210, 0.28)"
                  width={44}
                />
                <Tooltip
                  contentStyle={CHART_TOOLTIP_STYLE}
                  labelStyle={{ color: "#8aa0b8" }}
                  labelFormatter={(value) => `Sample #${value}`}
                />
                <Legend verticalAlign="top" height={32} />
                {chart.limits && (
                  <>
                    <ReferenceLine
                      yAxisId="pressure"
                      y={chart.limits.minPressure}
                      stroke="#fbbf24"
                      strokeDasharray="5 5"
                      strokeOpacity={0.7}
                    />
                    <ReferenceLine
                      yAxisId="pressure"
                      y={chart.limits.maxPressure}
                      stroke="#fbbf24"
                      strokeDasharray="5 5"
                      strokeOpacity={0.7}
                    />
                    <ReferenceLine
                      yAxisId="airflow"
                      y={chart.limits.minAirflow}
                      stroke="#60a5fa"
                      strokeDasharray="5 5"
                      strokeOpacity={0.7}
                    />
                  </>
                )}
                <Line
                  yAxisId="pressure"
                  type="monotone"
                  dataKey="pressure"
                  name={chart.pressureName}
                  stroke="#2dd4bf"
                  strokeWidth={2}
                  dot={{ r: 2 }}
                  activeDot={{ r: 5 }}
                  isAnimationActive={false}
                />
                <Line
                  yAxisId="airflow"
                  type="monotone"
                  dataKey="airflow"
                  name={chart.airflowName}
                  stroke="#60a5fa"
                  strokeWidth={2}
                  dot={{ r: 2 }}
                  activeDot={{ r: 5 }}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="chart-caption">{chart.caption}</p>
        </>
      )}
    </section>
  );
}

function AlertsPanel({ alerts, emptyText, sourceBadge }) {
  return (
    <section className="card">
      <div className="card-header">
        <div className="card-title">
          <span className="card-icon">
            <AlertTriangle size={18} />
          </span>
          <h2>Active Alerts</h2>
        </div>
        <div className="badge-group">
          <span className={`badge ${badgeClass(sourceBadge.tone)}`}>
            {sourceBadge.text}
          </span>
          <span className={`badge ${alerts.length > 0 ? "badge-danger" : "badge-ok"}`}>
            {alerts.length} active
          </span>
        </div>
      </div>

      {alerts.length === 0 ? (
        <div className="empty-state">
          <ShieldCheck size={28} />
          <p className="empty-title">No active alerts</p>
          <p className="empty-text">{emptyText}</p>
        </div>
      ) : (
        <ul className="alert-list">
          {alerts.map((alert) => (
            <li key={alert.code} className="alert-item" data-level={alert.severity}>
              <AlertTriangle size={18} />
              <div>
                <p className="alert-title">{alert.title}</p>
                <p className="alert-message">{alert.message}</p>
                <p className="alert-note">{alert.note}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EventIcon({ level }) {
  if (level === "critical" || level === "warning") {
    return <AlertTriangle size={16} />;
  }
  if (level === "cleared") return <ShieldCheck size={16} />;
  return <Info size={16} />;
}

function EventsPanel({ events, title, limit, sourceBadge }) {
  const visible = limit ? events.slice(0, limit) : events;
  return (
    <section className="card">
      <div className="card-header">
        <div className="card-title">
          <span className="card-icon">
            <ListChecks size={18} />
          </span>
          <h2>{title}</h2>
        </div>
        <div className="badge-group">
          <span className={`badge ${badgeClass(sourceBadge.tone)}`}>
            {sourceBadge.text}
          </span>
          <span className="badge badge-muted">
            {events.length} {events.length === 1 ? "event" : "events"}
          </span>
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="empty-state">
          <Clock size={28} />
          <p className="empty-title">No events recorded</p>
          <p className="empty-text">Fault and system events will appear here.</p>
        </div>
      ) : (
        <ul className="event-list">
          {visible.map((event) => (
            <li key={event.id} className="event-item" data-level={event.level}>
              <span className="event-icon">
                <EventIcon level={event.level} />
              </span>
              <span className="event-text">{event.text}</span>
              <span className="event-time">{event.time}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ---------- Live MQTT panels ---------- */

function connectionText(conn) {
  if (conn.status === "connecting") return "Connecting";
  if (conn.status === "disconnected") return "Disconnected";
  return conn.subscribed ? "Connected and subscribed" : "Connected, subscribing";
}

function telemetryText(telemetry, ageSeconds) {
  if (telemetry === "live") return `Receiving (last message ${ageSeconds} s ago)`;
  if (telemetry === "stale") return `Stale (last message ${ageSeconds} s ago)`;
  return "Waiting for the first message";
}

function reportedMainsText(reading) {
  if (!reading) return "--";
  if (reading.mainsPower === null) return "Not reported";
  return reading.mainsPower ? "Available" : "Failed";
}

function reportedBatteryText(reading) {
  if (!reading) return "--";
  if (reading.batteryPercent === null) return "Not reported";
  return `${reading.batteryPercent}%`;
}

/** Shared formatter for the new optional environmental fields in the live feed panel. */
function reportedEnvText(reading, field, unit) {
  if (!reading) return "--";
  const value = reading[field];
  if (value === null || value === undefined) return "Not reported";
  return `${value}${unit}`;
}

function LiveFeedPanel({
  conn,
  telemetry,
  ageSeconds,
  reading,
  messageCount,
  malformed,
  onReconnect,
}) {
  return (
    <section className="card">
      <div className="card-header">
        <div className="card-title">
          <span className="card-icon">
            <Radio size={18} />
          </span>
          <h2>Live MQTT Feed</h2>
        </div>
        <span className="badge badge-ok">Live Wokwi mode</span>
      </div>

      <dl className="kv-grid">
        <div className="kv">
          <dt>Broker</dt>
          <dd>{MQTT_URL}</dd>
        </div>
        <div className="kv">
          <dt>Topic</dt>
          <dd>{MQTT_TOPIC}</dd>
        </div>
        <div className="kv">
          <dt>Connection</dt>
          <dd>{connectionText(conn)}</dd>
        </div>
        <div className="kv">
          <dt>Telemetry</dt>
          <dd>{telemetryText(telemetry, ageSeconds)}</dd>
        </div>
        <div className="kv">
          <dt>Messages received</dt>
          <dd>{messageCount}</dd>
        </div>
        <div className="kv">
          <dt>Ignored (malformed)</dt>
          <dd>{malformed.count}</dd>
        </div>
        <div className="kv">
          <dt>Reported source</dt>
          <dd>{reading ? reading.source : "--"}</dd>
        </div>
        <div className="kv">
          <dt>Device-reported faults</dt>
          <dd>{reading ? reading.faults : "--"}</dd>
        </div>
        <div className="kv">
          <dt>Mains power (reported)</dt>
          <dd>{reportedMainsText(reading)}</dd>
        </div>
        <div className="kv">
          <dt>Backup battery (reported)</dt>
          <dd>{reportedBatteryText(reading)}</dd>
        </div>
        <div className="kv">
          <dt>CO₂ (reported)</dt>
          <dd>{reportedEnvText(reading, "co2", " ppm")}</dd>
        </div>
        <div className="kv">
          <dt>Temperature (reported)</dt>
          <dd>{reportedEnvText(reading, "temperature", "°C")}</dd>
        </div>
        <div className="kv">
          <dt>Humidity (reported)</dt>
          <dd>{reportedEnvText(reading, "humidity", "% RH")}</dd>
        </div>
        <div className="kv">
          <dt>PM2.5 (reported)</dt>
          <dd>{reportedEnvText(reading, "pm25", " µg/m³")}</dd>
        </div>
        <div className="kv">
          <dt>VOC (reported)</dt>
          <dd>{reportedEnvText(reading, "voc", " ppb")}</dd>
        </div>
      </dl>

      {conn.error && (
        <p className="feed-error" role="alert">
          <AlertTriangle size={15} />
          <span>{conn.error}</span>
        </p>
      )}
      {malformed.last && (
        <p className="feed-note">Last ignored message: {malformed.last}.</p>
      )}

      <div className="action-row">
        {conn.status === "disconnected" && (
          <button type="button" className="btn btn-primary" onClick={onReconnect}>
            <RotateCcw size={16} />
            Reconnect
          </button>
        )}
        <p className="action-hint">
          Values are shown exactly as the device publishes them, as raw counts
          from {LIVE_RANGE.min} to {LIVE_RANGE.max}. Fault status comes from the
          device&apos;s <code>faults</code> field. The dashboard limits are not
          applied.
        </p>
      </div>
    </section>
  );
}

function LiveSettingsCard() {
  return (
    <section className="card">
      <div className="card-header">
        <div className="card-title">
          <span className="card-icon">
            <Radio size={18} />
          </span>
          <h2>Live MQTT Connection</h2>
        </div>
        <span className="badge badge-muted">Read-only</span>
      </div>
      <dl className="kv-grid">
        <div className="kv">
          <dt>Broker (WebSocket, TLS)</dt>
          <dd>{MQTT_URL}</dd>
        </div>
        <div className="kv">
          <dt>Topic</dt>
          <dd>{MQTT_TOPIC}</dd>
        </div>
        <div className="kv">
          <dt>Stale after</dt>
          <dd>{STALE_AFTER_MS / 1000} s without a message</dd>
        </div>
        <div className="kv">
          <dt>Expected value range</dt>
          <dd>
            {LIVE_RANGE.min}–{LIVE_RANGE.max} (raw counts)
          </dd>
        </div>
        <div className="kv">
          <dt>Battery limits (ESP32)</dt>
          <dd>
            Low below {BATTERY_LOW_PERCENT}%, critical below {BATTERY_CRITICAL_PERCENT}%
          </dd>
        </div>
        <div className="kv">
          <dt>Environmental fault bits (ESP32)</dt>
          <dd>
            CO₂ 64 · Temp 128 · Humidity 256 · PM2.5 512 · VOC 1024
          </dd>
        </div>
      </dl>
      <p className="feed-note">
        Expected message:{" "}
        <code>
          {'{"pressure":4095,"airflow":2094,"faults":1,"source":"wokwi","mainsPower":true,"batteryPercent":87,"co2":650,"temperature":23.5,"humidity":48,"pm25":12,"voc":80}'}
        </code>
      </p>
      <p className="feed-note">
        <code>mainsPower</code>, <code>batteryPercent</code>, <code>co2</code>,{" "}
        <code>temperature</code>, <code>humidity</code>, <code>pm25</code> and{" "}
        <code>voc</code> are all optional. Older messages without them are
        still accepted.
      </p>
    </section>
  );
}

/* ---------- Local simulation controls ---------- */

function SliderControl({ id, label, unit, min, max, value, onChange, level, limitText }) {
  const percent = ((value - min) / (max - min)) * 100;
  return (
    <div className="control">
      <div className="control-head">
        <label className="control-label" htmlFor={id}>
          {label}
        </label>
        <span className="control-readout" data-level={level}>
          {value} {unit}
        </span>
      </div>
      <input
        id={id}
        className="range"
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        style={{ "--fill": `${percent}%` }}
      />
      <div className="range-scale">
        <span>{min}</span>
        <span>{limitText}</span>
        <span>{max}</span>
      </div>
    </div>
  );
}

function ControlsPanel({
  pressure,
  airflow,
  mainsPower,
  battery,
  co2,
  temperature,
  humidity,
  pm25,
  voc,
  faults,
  thresholds,
  envThresholds,
  started,
  onPressure,
  onAirflow,
  onMains,
  onBattery,
  onCo2,
  onTemperature,
  onHumidity,
  onPm25,
  onVoc,
  onStart,
  onReset,
}) {
  return (
    <section className="card">
      <div className="card-header">
        <div className="card-title">
          <span className="card-icon">
            <SlidersHorizontal size={18} />
          </span>
          <h2>Simulation Controls</h2>
        </div>
        <span className="badge badge-sim">Simulated data</span>
      </div>

      <div className="control-grid">
        <SliderControl
          id="pressure-slider"
          label="Airway Pressure"
          unit="cmH₂O"
          min={PRESSURE_RANGE.min}
          max={PRESSURE_RANGE.max}
          value={pressure}
          onChange={onPressure}
          level={started ? levelFor(faults, "pressure") : undefined}
          limitText={`Limits ${thresholds.minPressure}–${thresholds.maxPressure}`}
        />
        <SliderControl
          id="airflow-slider"
          label="Airflow"
          unit="L/min"
          min={AIRFLOW_RANGE.min}
          max={AIRFLOW_RANGE.max}
          value={airflow}
          onChange={onAirflow}
          level={started ? levelFor(faults, "airflow") : undefined}
          limitText={`Minimum ${thresholds.minAirflow}`}
        />
        <div className="control">
          <div className="control-head">
            <span className="control-label">Mains Power</span>
            <span
              className="control-readout"
              data-level={started && !mainsPower ? "critical" : undefined}
            >
              {mainsPower ? "Available" : "Failed"}
            </span>
          </div>
          <button
            type="button"
            className={`btn ${mainsPower ? "btn-ghost" : "btn-primary"}`}
            onClick={() => onMains(!mainsPower)}
            aria-pressed={!mainsPower}
          >
            <Plug size={16} />
            {mainsPower ? "Simulate mains failure" : "Restore mains power"}
          </button>
        </div>
        <SliderControl
          id="battery-slider"
          label="Backup Battery"
          unit="%"
          min={BATTERY_RANGE.min}
          max={BATTERY_RANGE.max}
          value={battery}
          onChange={onBattery}
          level={started ? levelFor(faults, "battery") : undefined}
          limitText={`Low ${BATTERY_LOW_PERCENT} · Critical ${BATTERY_CRITICAL_PERCENT}`}
        />
        <SliderControl
          id="co2-slider"
          label="CO₂ Concentration"
          unit="ppm"
          min={CO2_RANGE.min}
          max={CO2_RANGE.max}
          value={co2}
          onChange={onCo2}
          level={started ? levelFor(faults, "co2") : undefined}
          limitText={`Limit ${envThresholds.maxCO2}`}
        />
        <SliderControl
          id="temperature-slider"
          label="Temperature"
          unit="°C"
          min={TEMPERATURE_RANGE.min}
          max={TEMPERATURE_RANGE.max}
          value={temperature}
          onChange={onTemperature}
          level={started ? levelFor(faults, "temperature") : undefined}
          limitText={`Range ${envThresholds.minTemperature}–${envThresholds.maxTemperature}`}
        />
        <SliderControl
          id="humidity-slider"
          label="Humidity"
          unit="% RH"
          min={HUMIDITY_RANGE.min}
          max={HUMIDITY_RANGE.max}
          value={humidity}
          onChange={onHumidity}
          level={started ? levelFor(faults, "humidity") : undefined}
          limitText={`Limit ${envThresholds.maxHumidity}`}
        />
        <SliderControl
          id="pm25-slider"
          label="Particulate Matter (PM2.5)"
          unit="µg/m³"
          min={PM25_RANGE.min}
          max={PM25_RANGE.max}
          value={pm25}
          onChange={onPm25}
          level={started ? levelFor(faults, "pm25") : undefined}
          limitText={`Limit ${envThresholds.maxPM25}`}
        />
        <SliderControl
          id="voc-slider"
          label="VOC / Gas Levels"
          unit="ppb"
          min={VOC_RANGE.min}
          max={VOC_RANGE.max}
          value={voc}
          onChange={onVoc}
          level={started ? levelFor(faults, "voc") : undefined}
          limitText={`Limit ${envThresholds.maxVOC}`}
        />
      </div>

      <div className="action-row">
        {!started && (
          <button type="button" className="btn btn-primary" onClick={onStart}>
            <Play size={16} />
            Start simulation
          </button>
        )}
        <button type="button" className="btn btn-ghost" onClick={onReset}>
          <RotateCcw size={16} />
          Reset Simulation
        </button>
        <p className="action-hint">
          {started
            ? "Each pressure/airflow change adds a simulated sample to the chart. Mains, battery, and environmental changes update their readings and alerts."
            : "Moving a slider or changing mains power also starts the simulation."}
        </p>
      </div>
    </section>
  );
}

function ThresholdField({ id, label, unit, hint, value, min, max, onCommit }) {
  const [draft, setDraft] = useState(String(value));
  const [error, setError] = useState("");

  function commit() {
    const parsed = Number(draft);
    if (draft.trim() === "" || Number.isNaN(parsed)) {
      setDraft(String(value));
      setError("Enter a number.");
      return;
    }
    const clamped = Math.min(max, Math.max(min, Math.round(parsed)));
    const problem = onCommit(clamped);
    if (problem) {
      setError(problem);
      setDraft(String(value));
    } else {
      setError("");
      setDraft(String(clamped));
    }
  }

  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="field-input">
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setError("");
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          aria-invalid={error ? true : undefined}
        />
        <span className="field-unit">{unit}</span>
      </div>
      {error ? (
        <p className="field-error">{error}</p>
      ) : (
        <p className="field-hint">{hint}</p>
      )}
    </div>
  );
}

function SettingsPanel({ thresholds, envThresholds, onThreshold, onEnvThreshold, onReset }) {
  return (
    <>
      <section className="card">
        <div className="card-header">
          <div className="card-title">
            <span className="card-icon">
              <SlidersHorizontal size={18} />
            </span>
            <h2>Fault-Detection Limits</h2>
          </div>
          <span className="badge badge-sim">Local simulation only</span>
        </div>

        <div className="settings-grid">
          <ThresholdField
            key={"min-pressure-" + thresholds.minPressure}
            id="min-pressure"
            label="Minimum pressure"
            unit="cmH₂O"
            hint="Below this value: low-pressure warning."
            value={thresholds.minPressure}
            min={PRESSURE_RANGE.min}
            max={PRESSURE_RANGE.max}
            onCommit={(value) => onThreshold("minPressure", value)}
          />
          <ThresholdField
            key={"max-pressure-" + thresholds.maxPressure}
            id="max-pressure"
            label="Maximum pressure"
            unit="cmH₂O"
            hint="Above this value: high-pressure warning."
            value={thresholds.maxPressure}
            min={PRESSURE_RANGE.min}
            max={PRESSURE_RANGE.max}
            onCommit={(value) => onThreshold("maxPressure", value)}
          />
          <ThresholdField
            key={"min-airflow-" + thresholds.minAirflow}
            id="min-airflow"
            label="Minimum airflow"
            unit="L/min"
            hint="Below this value: low-airflow warning."
            value={thresholds.minAirflow}
            min={AIRFLOW_RANGE.min}
            max={AIRFLOW_RANGE.max}
            onCommit={(value) => onThreshold("minAirflow", value)}
          />
        </div>

        <div className="action-row">
          <button type="button" className="btn btn-ghost" onClick={onReset}>
            <RotateCcw size={16} />
            Reset Simulation
          </button>
          <p className="action-hint">
            Clears the local readings, chart, and event log, and restores the
            default limits. Live MQTT data is not affected.
          </p>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div className="card-title">
            <span className="card-icon">
              <Cloud size={18} />
            </span>
            <h2>Environmental Fault-Detection Limits</h2>
          </div>
          <span className="badge badge-sim">Local simulation only</span>
        </div>

        <div className="settings-grid">
          <ThresholdField
            key={"max-co2-" + envThresholds.maxCO2}
            id="max-co2"
            label="Maximum CO₂"
            unit="ppm"
            hint="Above this value: high-CO₂ warning."
            value={envThresholds.maxCO2}
            min={CO2_RANGE.min}
            max={CO2_RANGE.max}
            onCommit={(value) => onEnvThreshold("maxCO2", value)}
          />
          <ThresholdField
            key={"min-temperature-" + envThresholds.minTemperature}
            id="min-temperature"
            label="Minimum temperature"
            unit="°C"
            hint="Below this value: temperature-extreme warning."
            value={envThresholds.minTemperature}
            min={TEMPERATURE_RANGE.min}
            max={TEMPERATURE_RANGE.max}
            onCommit={(value) => onEnvThreshold("minTemperature", value)}
          />
          <ThresholdField
            key={"max-temperature-" + envThresholds.maxTemperature}
            id="max-temperature"
            label="Maximum temperature"
            unit="°C"
            hint="Above this value: temperature-extreme warning."
            value={envThresholds.maxTemperature}
            min={TEMPERATURE_RANGE.min}
            max={TEMPERATURE_RANGE.max}
            onCommit={(value) => onEnvThreshold("maxTemperature", value)}
          />
          <ThresholdField
            key={"max-humidity-" + envThresholds.maxHumidity}
            id="max-humidity"
            label="Maximum humidity"
            unit="% RH"
            hint="Above this value: high-humidity warning."
            value={envThresholds.maxHumidity}
            min={HUMIDITY_RANGE.min}
            max={HUMIDITY_RANGE.max}
            onCommit={(value) => onEnvThreshold("maxHumidity", value)}
          />
          <ThresholdField
            key={"max-pm25-" + envThresholds.maxPM25}
            id="max-pm25"
            label="Maximum PM2.5"
            unit="µg/m³"
            hint="Above this value: high-particulate warning."
            value={envThresholds.maxPM25}
            min={PM25_RANGE.min}
            max={PM25_RANGE.max}
            onCommit={(value) => onEnvThreshold("maxPM25", value)}
          />
          <ThresholdField
            key={"max-voc-" + envThresholds.maxVOC}
            id="max-voc"
            label="Maximum VOC"
            unit="ppb"
            hint="Above this value: high-VOC warning."
            value={envThresholds.maxVOC}
            min={VOC_RANGE.min}
            max={VOC_RANGE.max}
            onCommit={(value) => onEnvThreshold("maxVOC", value)}
          />
        </div>

        <div className="action-row">
          <p className="action-hint">
            These limits apply only to Local Simulation. Live Wokwi mode uses
            the device&apos;s own fault bits (CO₂ 64, Temperature 128,
            Humidity 256, PM2.5 512, VOC 1024) instead.
          </p>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div className="card-title">
            <span className="card-icon">
              <Info size={18} />
            </span>
            <h2>About This Dashboard</h2>
          </div>
        </div>
        <div className="about-text">
          <p>
            Local Simulation uses the sliders in this browser. Live Wokwi mode
            shows messages received over MQTT. The two data sources are kept
            separate and are never mixed.
          </p>
          <p>
            The public MQTT broker is open to anyone, so a message reporting
            &quot;wokwi&quot; as its source is not proof of where it came from.
            Never publish personal or real health data to it.
          </p>
          <p>
            The limits above are example values for teaching fault detection.
            They are not clinical alarm settings, and VENTIGUARD is not a
            validated medical device.
          </p>
        </div>
      </section>
    </>
  );
}

/* ---------- App ---------- */

function App() {
  const [activeNav, setActiveNav] = useState("overview");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [mode, setMode] = useState("live");

  // Local simulation state (sliders and power controls)
  const [started, setStarted] = useState(false);
  const [pressure, setPressure] = useState(DEFAULT_READINGS.pressure);
  const [airflow, setAirflow] = useState(DEFAULT_READINGS.airflow);
  const [mainsPower, setMainsPower] = useState(DEFAULT_READINGS.mainsPower);
  const [battery, setBattery] = useState(DEFAULT_READINGS.battery);
  const [thresholds, setThresholds] = useState(DEFAULT_THRESHOLDS);
  const [history, setHistory] = useState([]);
  const [events, setEvents] = useState([]);

  // Local simulation state for the new environmental telemetry. Kept as its
  // own group of state/thresholds so it never interferes with the existing
  // pressure/airflow/power simulation above.
  const [co2, setCo2] = useState(DEFAULT_ENV_READINGS.co2);
  const [temperature, setTemperature] = useState(DEFAULT_ENV_READINGS.temperature);
  const [humidity, setHumidity] = useState(DEFAULT_ENV_READINGS.humidity);
  const [pm25, setPm25] = useState(DEFAULT_ENV_READINGS.pm25);
  const [voc, setVoc] = useState(DEFAULT_ENV_READINGS.voc);
  const [envThresholds, setEnvThresholds] = useState(DEFAULT_ENV_THRESHOLDS);

  // Live MQTT state (kept completely separate from the local simulation)
  const [conn, setConn] = useState({
    status: "connecting",
    subscribed: false,
    error: "",
  });
  const [liveReading, setLiveReading] = useState(null);
  const [liveHistory, setLiveHistory] = useState([]);
  const [liveEvents, setLiveEvents] = useState([]);
  const [messageCount, setMessageCount] = useState(0);
  const [malformed, setMalformed] = useState({ count: 0, last: "" });
  const [now, setNow] = useState(() => Date.now());

  const clientRef = useRef(null);
  const lastReceivedRef = useRef(null);
  const hasReceivedRef = useRef(false);
  const staleLoggedRef = useRef(false);
  const lastLegacyFaultsRef = useRef(null); // pressure/airflow bits only
  const lastMainsFailRef = useRef(null); // boolean, from fault bit 8
  const lastBatteryRankRef = useRef(null); // 0 ok, 1 low, 2 critical
  // Environmental fault bits, each tracked independently so they never
  // overwrite or clear the pressure/airflow/power/battery fault tracking above.
  const lastCo2FaultRef = useRef(null);
  const lastTempFaultRef = useRef(null);
  const lastHumidityFaultRef = useRef(null);
  const lastPm25FaultRef = useRef(null);
  const lastVocFaultRef = useRef(null);
  const lastMalformedEventRef = useRef(0);
  const hadConnectionRef = useRef(false);
  const connectionLostRef = useRef(false);
  const lastErrorRef = useRef("");

  /* ----- MQTT connection (runs once; disconnects on unmount) ----- */
  useEffect(() => {
    let cancelled = false;

    const options = {
      clientId: `ventiguard-web-${Math.random().toString(16).slice(2, 10)}`,
      clean: true,
      reconnectPeriod: 3000,
      connectTimeout: 10000,
      keepalive: 30,
    };
    if (MQTT_USERNAME) options.username = MQTT_USERNAME;
    if (MQTT_PASSWORD) options.password = MQTT_PASSWORD;

    function addLiveEvents(list) {
      if (cancelled || list.length === 0) return;
      setLiveEvents((prev) => [...list, ...prev].slice(0, EVENT_LIMIT));
    }

    let client;
    try {
      client = mqtt.connect(MQTT_URL, options);
    } catch (error) {
      const message = `Could not start the MQTT client: ${error.message}`;
      queueMicrotask(() => {
        if (cancelled) return;
        setConn({
          status: "disconnected",
          subscribed: false,
          error: message,
        });
      });
      return () => {
        cancelled = true;
      };
    }
    clientRef.current = client;

    client.on("connect", () => {
      if (cancelled) return;
      setConn({ status: "connected", subscribed: false, error: "" });
      lastErrorRef.current = "";

      if (connectionLostRef.current) {
        connectionLostRef.current = false;
        addLiveEvents([makeEvent("info", "MQTT broker connection restored.")]);
      } else if (!hadConnectionRef.current) {
        addLiveEvents([
          makeEvent("info", "Connected to the MQTT broker. Waiting for telemetry."),
        ]);
      }
      hadConnectionRef.current = true;

      // Subscribe on every (re)connect because the session is clean.
      client.subscribe(MQTT_TOPIC, { qos: 0 }, (error, granted) => {
        if (cancelled) return;
        if (error) {
          const message = `Subscription failed: ${error.message}`;
          setConn((prev) => ({ ...prev, error: message }));
          addLiveEvents([makeEvent("warning", message)]);
          return;
        }
        if (Array.isArray(granted) && granted.some((entry) => entry.qos === 128)) {
          const message = "The broker refused the subscription to the telemetry topic.";
          setConn((prev) => ({ ...prev, error: message }));
          addLiveEvents([makeEvent("warning", message)]);
          return;
        }
        setConn((prev) => ({ ...prev, subscribed: true, error: "" }));
      });
    });

    client.on("reconnect", () => {
      if (cancelled) return;
      setConn((prev) => ({ ...prev, status: "connecting" }));
    });

    client.on("close", () => {
      if (cancelled) return;
      setConn((prev) => ({ ...prev, status: "disconnected", subscribed: false }));
      if (hadConnectionRef.current && !connectionLostRef.current) {
        connectionLostRef.current = true;
        addLiveEvents([makeEvent("warning", "MQTT broker connection lost.")]);
      }
    });

    client.on("offline", () => {
      if (cancelled) return;
      setConn((prev) => ({ ...prev, status: "disconnected", subscribed: false }));
    });

    client.on("error", (error) => {
      if (cancelled) return;
      const message =
        error && error.message ? error.message : "Unknown MQTT error";
      setConn((prev) => ({ ...prev, error: message }));
      if (lastErrorRef.current !== message) {
        lastErrorRef.current = message;
        addLiveEvents([makeEvent("warning", `MQTT error: ${message}`)]);
      }
    });

    client.on("message", (topic, payload) => {
      if (cancelled || topic !== MQTT_TOPIC) return;

      const receivedAt = Date.now();
      const result = parseTelemetry(payload);

      if (!result.ok) {
        setMalformed((prev) => ({ count: prev.count + 1, last: result.reason }));
        if (receivedAt - lastMalformedEventRef.current > MALFORMED_EVENT_GAP_MS) {
          lastMalformedEventRef.current = receivedAt;
          addLiveEvents([
            makeEvent("warning", `Ignored a malformed message: ${result.reason}.`),
          ]);
        }
        return;
      }

      const { data } = result;
      const newEvents = [];

      if (!hasReceivedRef.current) {
        hasReceivedRef.current = true;
        newEvents.push(
          makeEvent(
            "info",
            `First telemetry message received (reported source: ${data.source}).`
          )
        );
      } else if (staleLoggedRef.current) {
        newEvents.push(makeEvent("info", "Telemetry resumed."));
      }
      staleLoggedRef.current = false;

      // Pressure and airflow fault bits (1, 2, 4). Logged as before.
      const legacyNow = data.faults & PRESSURE_AIRFLOW_MASK;
      const legacyPrev = lastLegacyFaultsRef.current ?? 0;
      if (legacyNow > 0 && legacyPrev !== legacyNow) {
        newEvents.push(
          legacyPrev > 0
            ? makeEvent(
                "critical",
                `Device fault value changed from ${legacyPrev} to ${legacyNow}.`
              )
            : makeEvent("critical", `Device reports a fault (faults = ${legacyNow}).`)
        );
      } else if (legacyNow === 0 && legacyPrev > 0) {
        newEvents.push(
          makeEvent("cleared", "Pressure and airflow fault cleared (device).")
        );
      }
      lastLegacyFaultsRef.current = legacyNow;

      // Mains power fault bit (8), tracked separately from the other bits.
      const mainsFailNow = (data.faults & FAULT_BITS.MAINS_FAILURE) !== 0;
      const mainsFailPrev = lastMainsFailRef.current ?? false;
      if (mainsFailNow && !mainsFailPrev) {
        newEvents.push(makeEvent("critical", "Mains power failure reported by device."));
      } else if (!mainsFailNow && mainsFailPrev) {
        newEvents.push(
          makeEvent("cleared", "Mains power restored (reported by device).")
        );
      }
      lastMainsFailRef.current = mainsFailNow;

      // Battery fault bits (16, 32), tracked separately.
      const batteryNow = batteryRankFromFaults(data.faults);
      const batteryPrev = lastBatteryRankRef.current ?? 0;
      const batteryPctText =
        data.batteryPercent !== null ? ` (${data.batteryPercent}%)` : "";
      if (batteryNow > batteryPrev) {
        newEvents.push(
          batteryNow === 2
            ? makeEvent(
                "critical",
                `Backup battery critically low${batteryPctText}.`
              )
            : makeEvent("warning", `Backup battery low${batteryPctText}.`)
        );
      } else if (batteryNow < batteryPrev) {
        newEvents.push(
          batteryNow === 0
            ? makeEvent("cleared", `Backup battery warning cleared${batteryPctText}.`)
            : makeEvent("info", `Backup battery level improved${batteryPctText}.`)
        );
      }
      lastBatteryRankRef.current = batteryNow;

      // Environmental fault bits (64, 128, 256, 512, 1024). Each is tracked
      // and logged independently, so none of these can mask or clear the
      // pressure/airflow or power/battery faults handled above.
      const co2FaultNow = (data.faults & FAULT_BITS.HIGH_CO2) !== 0;
      const co2FaultPrev = lastCo2FaultRef.current ?? false;
      if (co2FaultNow && !co2FaultPrev) {
        newEvents.push(
          makeEvent(
            "warning",
            `High CO₂ reported by device${
              data.co2 !== null ? ` (${data.co2} ppm)` : ""
            }.`
          )
        );
      } else if (!co2FaultNow && co2FaultPrev) {
        newEvents.push(makeEvent("cleared", "High CO₂ fault cleared (device)."));
      }
      lastCo2FaultRef.current = co2FaultNow;

      const tempFaultNow = (data.faults & FAULT_BITS.TEMP_EXTREME) !== 0;
      const tempFaultPrev = lastTempFaultRef.current ?? false;
      if (tempFaultNow && !tempFaultPrev) {
        newEvents.push(
          makeEvent(
            "warning",
            `Temperature extreme reported by device${
              data.temperature !== null ? ` (${data.temperature}°C)` : ""
            }.`
          )
        );
      } else if (!tempFaultNow && tempFaultPrev) {
        newEvents.push(
          makeEvent("cleared", "Temperature extreme fault cleared (device).")
        );
      }
      lastTempFaultRef.current = tempFaultNow;

      const humidityFaultNow = (data.faults & FAULT_BITS.HIGH_HUMIDITY) !== 0;
      const humidityFaultPrev = lastHumidityFaultRef.current ?? false;
      if (humidityFaultNow && !humidityFaultPrev) {
        newEvents.push(
          makeEvent(
            "warning",
            `High humidity reported by device${
              data.humidity !== null ? ` (${data.humidity}% RH)` : ""
            }.`
          )
        );
      } else if (!humidityFaultNow && humidityFaultPrev) {
        newEvents.push(makeEvent("cleared", "High humidity fault cleared (device)."));
      }
      lastHumidityFaultRef.current = humidityFaultNow;

      const pm25FaultNow = (data.faults & FAULT_BITS.HIGH_PM25) !== 0;
      const pm25FaultPrev = lastPm25FaultRef.current ?? false;
      if (pm25FaultNow && !pm25FaultPrev) {
        newEvents.push(
          makeEvent(
            "warning",
            `High PM2.5 reported by device${
              data.pm25 !== null ? ` (${data.pm25} µg/m³)` : ""
            }.`
          )
        );
      } else if (!pm25FaultNow && pm25FaultPrev) {
        newEvents.push(makeEvent("cleared", "High PM2.5 fault cleared (device)."));
      }
      lastPm25FaultRef.current = pm25FaultNow;

      const vocFaultNow = (data.faults & FAULT_BITS.HIGH_VOC) !== 0;
      const vocFaultPrev = lastVocFaultRef.current ?? false;
      if (vocFaultNow && !vocFaultPrev) {
        newEvents.push(
          makeEvent(
            "warning",
            `High VOC reported by device${
              data.voc !== null ? ` (${data.voc} ppb)` : ""
            }.`
          )
        );
      } else if (!vocFaultNow && vocFaultPrev) {
        newEvents.push(makeEvent("cleared", "High VOC fault cleared (device)."));
      }
      lastVocFaultRef.current = vocFaultNow;

      lastReceivedRef.current = receivedAt;

      setLiveReading({ ...data, receivedAt });
      setNow(receivedAt);
      setMessageCount((count) => count + 1);
      setLiveHistory((prev) => {
        const lastSample = prev.length > 0 ? prev[prev.length - 1].sample : 0;
        return [
          ...prev,
          {
            sample: lastSample + 1,
            pressure: data.pressure,
            airflow: data.airflow,
            faults: data.faults,
            co2: data.co2,
            temperature: data.temperature,
            humidity: data.humidity,
            pm25: data.pm25,
            voc: data.voc,
          },
        ].slice(-HISTORY_LIMIT);
      });
      addLiveEvents(newEvents.reverse());
    });

    return () => {
      cancelled = true;
      clientRef.current = null;
      client.end();
    };
  }, []);

  /* ----- One-second clock for stale-telemetry detection ----- */
  useEffect(() => {
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);

      const last = lastReceivedRef.current;
      if (last && current - last > STALE_AFTER_MS && !staleLoggedRef.current) {
        staleLoggedRef.current = true;
        const staleEvent = makeEvent(
          "warning",
          `No telemetry for more than ${STALE_AFTER_MS / 1000} seconds. Data is stale.`
        );
        setLiveEvents((prev) => [staleEvent, ...prev].slice(0, EVENT_LIMIT));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  /* ----- Local simulation logic ----- */

  function simState() {
    return {
      pressure,
      airflow,
      thresholds,
      mainsPower,
      battery,
      co2,
      temperature,
      humidity,
      pm25,
      voc,
      envThresholds,
    };
  }

  function allSimFaults(state) {
    return [
      ...evaluateFaults(state.pressure, state.airflow, state.thresholds),
      ...evaluatePowerFaults(state.mainsPower, state.battery),
      ...evaluateEnvironmentFaults(
        state.co2,
        state.temperature,
        state.humidity,
        state.pm25,
        state.voc,
        state.envThresholds
      ),
    ];
  }

  const faults = started ? allSimFaults(simState()) : [];

  function commit(patch, addSample) {
    const prev = simState();
    const next = { ...prev, ...patch };
    const previousFaults = started ? allSimFaults(prev) : [];
    const nextFaults = allSimFaults(next);

    const newEvents = [];
    if (!started) {
      newEvents.push(makeEvent("info", "Simulation started using simulated data."));
    }
    nextFaults.forEach((fault) => {
      if (!previousFaults.some((old) => old.code === fault.code)) {
        newEvents.push(makeEvent(fault.severity, `${fault.title}: ${fault.message}`));
      }
    });
    previousFaults.forEach((old) => {
      if (!nextFaults.some((fault) => fault.code === old.code)) {
        newEvents.push(makeEvent("cleared", `${old.title} cleared.`));
      }
    });

    setStarted(true);
    setPressure(next.pressure);
    setAirflow(next.airflow);
    setMainsPower(next.mainsPower);
    setBattery(next.battery);
    setThresholds(next.thresholds);
    setCo2(next.co2);
    setTemperature(next.temperature);
    setHumidity(next.humidity);
    setPm25(next.pm25);
    setVoc(next.voc);
    setEnvThresholds(next.envThresholds);

    if (addSample) {
      setHistory((prevHistory) => {
        const lastSample =
          prevHistory.length > 0 ? prevHistory[prevHistory.length - 1].sample : 0;
        return [
          ...prevHistory,
          {
            sample: lastSample + 1,
            pressure: next.pressure,
            airflow: next.airflow,
            co2: next.co2,
            temperature: next.temperature,
            humidity: next.humidity,
            pm25: next.pm25,
            voc: next.voc,
          },
        ].slice(-HISTORY_LIMIT);
      });
    }

    if (newEvents.length > 0) {
      setEvents((prevEvents) => [...newEvents.reverse(), ...prevEvents].slice(0, EVENT_LIMIT));
    }
  }

  function handlePressure(value) {
    commit({ pressure: value }, true);
  }

  function handleAirflow(value) {
    commit({ airflow: value }, true);
  }

  function handleMains(value) {
    commit({ mainsPower: value }, false);
  }

  function handleBattery(value) {
    commit({ battery: value }, false);
  }

  function handleCo2(value) {
    commit({ co2: value }, false);
  }

  function handleTemperature(value) {
    commit({ temperature: value }, false);
  }

  function handleHumidity(value) {
    commit({ humidity: value }, false);
  }

  function handlePm25(value) {
    commit({ pm25: value }, false);
  }

  function handleVoc(value) {
    commit({ voc: value }, false);
  }

  function handleStart() {
    commit({}, true);
  }

  function handleThreshold(key, value) {
    const next = { ...thresholds, [key]: value };
    if (next.minPressure >= next.maxPressure) {
      return "Minimum pressure must be lower than maximum pressure.";
    }
    if (started) {
      commit({ thresholds: next }, false);
    } else {
      setThresholds(next);
    }
    return null;
  }

  function handleEnvThreshold(key, value) {
    const next = { ...envThresholds, [key]: value };
    if (next.minTemperature >= next.maxTemperature) {
      return "Minimum temperature must be lower than maximum temperature.";
    }
    if (started) {
      commit({ envThresholds: next }, false);
    } else {
      setEnvThresholds(next);
    }
    return null;
  }

  function handleReset() {
    setStarted(false);
    setPressure(DEFAULT_READINGS.pressure);
    setAirflow(DEFAULT_READINGS.airflow);
    setMainsPower(DEFAULT_READINGS.mainsPower);
    setBattery(DEFAULT_READINGS.battery);
    setThresholds(DEFAULT_THRESHOLDS);
    setCo2(DEFAULT_ENV_READINGS.co2);
    setTemperature(DEFAULT_ENV_READINGS.temperature);
    setHumidity(DEFAULT_ENV_READINGS.humidity);
    setPm25(DEFAULT_ENV_READINGS.pm25);
    setVoc(DEFAULT_ENV_READINGS.voc);
    setEnvThresholds(DEFAULT_ENV_THRESHOLDS);
    setHistory([]);
    setEvents([]);
  }

  function handleReconnect() {
    const client = clientRef.current;
    if (!client) return;
    setConn((prev) => ({ ...prev, status: "connecting", error: "" }));
    try {
      client.reconnect();
    } catch (error) {
      setConn({
        status: "disconnected",
        subscribed: false,
        error: `Reconnect failed: ${error.message}`,
      });
    }
  }

  /* ----- Derived live state ----- */

  const ageMs = liveReading ? Math.max(0, now - liveReading.receivedAt) : null;
  const ageSeconds = ageMs === null ? null : Math.round(ageMs / 1000);
  let telemetry = "waiting";
  if (liveReading) telemetry = ageMs > STALE_AFTER_MS ? "stale" : "live";

  const liveAlerts = [];
  const staleSuffix = telemetry === "stale" ? " (last value received)" : "";
  if (liveReading && (liveReading.faults & PRESSURE_AIRFLOW_MASK) > 0) {
    liveAlerts.push({
      code: "DEVICE_FAULT",
      sensor: "device",
      severity: "critical",
      title: "Fault reported by device",
      message: `The device reports pressure/airflow faults = ${
        liveReading.faults & PRESSURE_AIRFLOW_MASK
      }${staleSuffix}.`,
      note: "Educational note: what this value means is defined by the ESP32 code, which this dashboard does not interpret.",
    });
  }
  if (liveReading && (liveReading.faults & FAULT_BITS.MAINS_FAILURE) !== 0) {
    liveAlerts.push({
      code: "MAINS_FAILURE",
      sensor: "power",
      severity: "critical",
      title: "Mains power failure",
      message: `The device reports mains power is unavailable (faults bit ${FAULT_BITS.MAINS_FAILURE})${staleSuffix}.`,
      note: "Educational note: the backup battery is the only power source while mains is down.",
    });
  }
  const liveBatteryRank = liveReading ? batteryRankFromFaults(liveReading.faults) : 0;
  const liveBatteryPctText =
    liveReading && liveReading.batteryPercent !== null
      ? ` at ${liveReading.batteryPercent}%`
      : "";
  if (liveBatteryRank === 2) {
    liveAlerts.push({
      code: "BATTERY_CRITICAL",
      sensor: "battery",
      severity: "critical",
      title: "Critically low backup battery",
      message: `The device reports the battery is critically low${liveBatteryPctText} (faults bit ${FAULT_BITS.CRITICAL_BATTERY})${staleSuffix}.`,
      note: `Device limit: critical below ${BATTERY_CRITICAL_PERCENT}%.`,
    });
  } else if (liveBatteryRank === 1) {
    liveAlerts.push({
      code: "BATTERY_LOW",
      sensor: "battery",
      severity: "warning",
      title: "Low backup battery",
      message: `The device reports the battery is low${liveBatteryPctText} (faults bit ${FAULT_BITS.LOW_BATTERY})${staleSuffix}.`,
      note: `Device limit: low below ${BATTERY_LOW_PERCENT}%.`,
    });
  }
  // Environmental alerts, derived the same way as the faults above: each
  // bit is its own alert, so none of them can hide another.
  if (liveReading && (liveReading.faults & FAULT_BITS.HIGH_CO2) !== 0) {
    liveAlerts.push({
      code: "HIGH_CO2",
      sensor: "co2",
      severity: "warning",
      title: "High CO₂ concentration",
      message: `The device reports high CO₂${
        liveReading.co2 !== null ? ` (${liveReading.co2} ppm)` : ""
      } (faults bit ${FAULT_BITS.HIGH_CO2})${staleSuffix}.`,
      note: "Educational note: elevated CO₂ can indicate poor ventilation.",
    });
  }
  if (liveReading && (liveReading.faults & FAULT_BITS.TEMP_EXTREME) !== 0) {
    liveAlerts.push({
      code: "TEMP_EXTREME",
      sensor: "temperature",
      severity: "warning",
      title: "Temperature out of range",
      message: `The device reports an extreme temperature${
        liveReading.temperature !== null ? ` (${liveReading.temperature}°C)` : ""
      } (faults bit ${FAULT_BITS.TEMP_EXTREME})${staleSuffix}.`,
      note: "Educational note: extreme temperatures can affect sensor accuracy and patient comfort.",
    });
  }
  if (liveReading && (liveReading.faults & FAULT_BITS.HIGH_HUMIDITY) !== 0) {
    liveAlerts.push({
      code: "HIGH_HUMIDITY",
      sensor: "humidity",
      severity: "warning",
      title: "High humidity",
      message: `The device reports high humidity${
        liveReading.humidity !== null ? ` (${liveReading.humidity}% RH)` : ""
      } (faults bit ${FAULT_BITS.HIGH_HUMIDITY})${staleSuffix}.`,
      note: "Educational note: high humidity can promote condensation in the breathing circuit.",
    });
  }
  if (liveReading && (liveReading.faults & FAULT_BITS.HIGH_PM25) !== 0) {
    liveAlerts.push({
      code: "HIGH_PM25",
      sensor: "pm25",
      severity: "warning",
      title: "High particulate matter",
      message: `The device reports high PM2.5${
        liveReading.pm25 !== null ? ` (${liveReading.pm25} µg/m³)` : ""
      } (faults bit ${FAULT_BITS.HIGH_PM25})${staleSuffix}.`,
      note: "Educational note: elevated PM2.5 can indicate filter degradation or poor air quality.",
    });
  }
  if (liveReading && (liveReading.faults & FAULT_BITS.HIGH_VOC) !== 0) {
    liveAlerts.push({
      code: "HIGH_VOC",
      sensor: "voc",
      severity: "warning",
      title: "High VOC / gas levels",
      message: `The device reports high VOC${
        liveReading.voc !== null ? ` (${liveReading.voc} ppb)` : ""
      } (faults bit ${FAULT_BITS.HIGH_VOC})${staleSuffix}.`,
      note: "Educational note: elevated VOC readings can indicate off-gassing or chemical contamination.",
    });
  }
  if (telemetry === "stale") {
    liveAlerts.push({
      code: "TELEMETRY_STALE",
      sensor: "link",
      severity: "warning",
      title: "Telemetry is stale",
      message: `No message for ${ageSeconds} s (limit ${STALE_AFTER_MS / 1000} s).`,
      note: "The values shown are the last ones received, not current readings.",
    });
  }
  if (conn.status === "disconnected") {
    liveAlerts.push({
      code: "MQTT_DISCONNECTED",
      sensor: "link",
      severity: "warning",
      title: "MQTT disconnected",
      message: conn.error || "The browser is not connected to the MQTT broker.",
      note: "Use Reconnect on the Live Monitoring page, or switch to Local Simulation.",
    });
  }

  /* ----- Build the view for the selected mode ----- */

  const isLive = mode === "live";
  let view;

  if (isLive) {
    const hasData = liveReading !== null;
    let badge = { text: "No data", tone: "muted" };
    if (telemetry === "live") badge = { text: "Live Wokwi", tone: "live" };
    if (telemetry === "stale") badge = { text: "Stale", tone: "warn" };

    let caption = "Waiting for the first message";
    if (telemetry === "live") caption = "Raw value as published by the device";
    if (telemetry === "stale") caption = `Last value, received ${ageSeconds} s ago`;

    let mainsValue = "--";
    if (hasData) {
      if (liveReading.mainsPower === true) mainsValue = "Available";
      else if (liveReading.mainsPower === false) mainsValue = "Failed";
      else mainsValue = "Not reported";
    }
    const batteryReported = hasData && liveReading.batteryPercent !== null;
    let batteryValue = "--";
    if (hasData) batteryValue = batteryReported ? liveReading.batteryPercent : "Not reported";

    view = {
      status: getLiveStatus(conn, telemetry, liveReading, ageSeconds),
      alerts: liveAlerts,
      alertsEmptyText: hasData
        ? "The device is reporting no faults."
        : "Alerts will be listed here once telemetry arrives.",
      events: liveEvents,
      eventTitle: "Live Event Log",
      history: liveHistory,
      badge,
      sourceBadge: { text: "Live Wokwi", tone: "live" },
      cards: {
        pressure: {
          value: hasData ? liveReading.pressure : "--",
          unit: LIVE_UNIT,
          caption,
          level: undefined,
        },
        airflow: {
          value: hasData ? liveReading.airflow : "--",
          unit: LIVE_UNIT,
          caption,
          level: undefined,
        },
      },
      power: {
        mainsValue,
        mainsCaption: hasData ? caption : "Waiting for the first message",
        mainsLevel:
          hasData && (liveReading.faults & FAULT_BITS.MAINS_FAILURE) !== 0
            ? "critical"
            : undefined,
        batteryValue,
        batteryUnit: batteryReported ? "%" : "",
        batteryPercent: batteryReported ? liveReading.batteryPercent : null,
        batteryLevel: hasData ? batteryLevelFromFaults(liveReading.faults) : undefined,
        batteryCaption: !hasData
          ? "Waiting for the first message"
          : batteryReported
          ? `Device limits: low below ${BATTERY_LOW_PERCENT}%, critical below ${BATTERY_CRITICAL_PERCENT}%`
          : "Battery level not included in the latest message",
      },
      env: {
        co2: {
          value: hasData && liveReading.co2 !== null ? liveReading.co2 : "--",
          unit: "ppm",
          caption:
            hasData && liveReading.co2 !== null
              ? caption
              : hasData
              ? "Not reported in the latest message"
              : "Waiting for the first message",
          level:
            hasData && (liveReading.faults & FAULT_BITS.HIGH_CO2) !== 0
              ? "warning"
              : undefined,
        },
        temperature: {
          value:
            hasData && liveReading.temperature !== null ? liveReading.temperature : "--",
          unit: "°C",
          caption:
            hasData && liveReading.temperature !== null
              ? caption
              : hasData
              ? "Not reported in the latest message"
              : "Waiting for the first message",
          level:
            hasData && (liveReading.faults & FAULT_BITS.TEMP_EXTREME) !== 0
              ? "warning"
              : undefined,
        },
        humidity: {
          value: hasData && liveReading.humidity !== null ? liveReading.humidity : "--",
          unit: "% RH",
          caption:
            hasData && liveReading.humidity !== null
              ? caption
              : hasData
              ? "Not reported in the latest message"
              : "Waiting for the first message",
          level:
            hasData && (liveReading.faults & FAULT_BITS.HIGH_HUMIDITY) !== 0
              ? "warning"
              : undefined,
        },
        pm25: {
          value: hasData && liveReading.pm25 !== null ? liveReading.pm25 : "--",
          unit: "µg/m³",
          caption:
            hasData && liveReading.pm25 !== null
              ? caption
              : hasData
              ? "Not reported in the latest message"
              : "Waiting for the first message",
          level:
            hasData && (liveReading.faults & FAULT_BITS.HIGH_PM25) !== 0
              ? "warning"
              : undefined,
        },
        voc: {
          value: hasData && liveReading.voc !== null ? liveReading.voc : "--",
          unit: "ppb",
          caption:
            hasData && liveReading.voc !== null
              ? caption
              : hasData
              ? "Not reported in the latest message"
              : "Waiting for the first message",
          level:
            hasData && (liveReading.faults & FAULT_BITS.HIGH_VOC) !== 0
              ? "warning"
              : undefined,
        },
      },
      chart: {
        pressureDomain: [LIVE_RANGE.min, LIVE_RANGE.max],
        airflowDomain: [LIVE_RANGE.min, LIVE_RANGE.max],
        pressureName: "Pressure (raw counts)",
        airflowName: "Airflow (raw counts)",
        limits: null,
        caption: `Both axes show raw counts as published by the device (${LIVE_RANGE.min}–${LIVE_RANGE.max}). Dashboard limit lines are not drawn in live mode. Showing the latest ${HISTORY_LIMIT} live samples at most.`,
      },
      empty: {
        title: "Waiting for telemetry",
        text: "A point is added to this chart for every valid message received on the telemetry topic.",
      },
    };
  } else {
    view = {
      status: getStatus(started, faults),
      alerts: faults,
      alertsEmptyText: started
        ? "All simulated readings are within the configured limits."
        : "Alerts will be listed here when faults are detected.",
      events,
      eventTitle: "Simulated Event Log",
      history,
      badge: started
        ? { text: "Simulated data", tone: "sim" }
        : { text: "No data", tone: "muted" },
      sourceBadge: { text: "Simulated", tone: "sim" },
      cards: {
        pressure: {
          value: started ? pressure : "--",
          unit: "cmH₂O",
          caption: started
            ? `Limits: ${thresholds.minPressure}–${thresholds.maxPressure} cmH₂O`
            : "Awaiting simulation start",
          level: levelFor(faults, "pressure"),
        },
        airflow: {
          value: started ? airflow : "--",
          unit: "L/min",
          caption: started
            ? `Minimum: ${thresholds.minAirflow} L/min`
            : "Awaiting simulation start",
          level: levelFor(faults, "airflow"),
        },
      },
      power: {
        mainsValue: started ? (mainsPower ? "Available" : "Failed") : "--",
        mainsCaption: started
          ? mainsPower
            ? "Simulated mains supply"
            : "Simulated mains failure"
          : "Awaiting simulation start",
        mainsLevel: started ? levelFor(faults, "power") : undefined,
        batteryValue: started ? battery : "--",
        batteryUnit: started ? "%" : "",
        batteryPercent: started ? battery : null,
        batteryLevel: started ? levelFor(faults, "battery") : undefined,
        batteryCaption: started
          ? `Low below ${BATTERY_LOW_PERCENT}%, critical below ${BATTERY_CRITICAL_PERCENT}%`
          : "Awaiting simulation start",
      },
      env: {
        co2: {
          value: started ? co2 : "--",
          unit: "ppm",
          caption: started
            ? `Limit: ${envThresholds.maxCO2} ppm`
            : "Awaiting simulation start",
          level: levelFor(faults, "co2"),
        },
        temperature: {
          value: started ? temperature : "--",
          unit: "°C",
          caption: started
            ? `Range: ${envThresholds.minTemperature}–${envThresholds.maxTemperature}°C`
            : "Awaiting simulation start",
          level: levelFor(faults, "temperature"),
        },
        humidity: {
          value: started ? humidity : "--",
          unit: "% RH",
          caption: started
            ? `Limit: ${envThresholds.maxHumidity}% RH`
            : "Awaiting simulation start",
          level: levelFor(faults, "humidity"),
        },
        pm25: {
          value: started ? pm25 : "--",
          unit: "µg/m³",
          caption: started
            ? `Limit: ${envThresholds.maxPM25} µg/m³`
            : "Awaiting simulation start",
          level: levelFor(faults, "pm25"),
        },
        voc: {
          value: started ? voc : "--",
          unit: "ppb",
          caption: started
            ? `Limit: ${envThresholds.maxVOC} ppb`
            : "Awaiting simulation start",
          level: levelFor(faults, "voc"),
        },
      },
      chart: {
        pressureDomain: [PRESSURE_RANGE.min, PRESSURE_RANGE.max],
        airflowDomain: [AIRFLOW_RANGE.min, AIRFLOW_RANGE.max],
        pressureName: "Airway pressure (cmH₂O)",
        airflowName: "Airflow (L/min)",
        limits: thresholds,
        caption: `Left axis: pressure. Right axis: airflow. Dashed lines show the configured limits. Showing the latest ${HISTORY_LIMIT} simulated samples at most.`,
      },
      empty: {
        title: "Trend charts will appear here",
        text: "Move a slider in Live Monitoring to start the simulation. Each change adds a point to the chart.",
      },
    };
  }

  const sensorGrid = <SensorGrid cards={view.cards} badge={view.badge} />;
  const powerGrid = <PowerGrid power={view.power} badge={view.badge} />;
  const envGrid = <EnvGrid env={view.env} badge={view.badge} />;
  const statusCard = <StatusCard status={view.status} />;
  const alertsPanel = (
    <AlertsPanel
      alerts={view.alerts}
      emptyText={view.alertsEmptyText}
      sourceBadge={view.sourceBadge}
    />
  );

  let page;
  if (activeNav === "live") {
    page = (
      <>
        {statusCard}
        {isLive ? (
          <LiveFeedPanel
            conn={conn}
            telemetry={telemetry}
            ageSeconds={ageSeconds}
            reading={liveReading}
            messageCount={messageCount}
            malformed={malformed}
            onReconnect={handleReconnect}
          />
        ) : (
          <ControlsPanel
            pressure={pressure}
            airflow={airflow}
            mainsPower={mainsPower}
            battery={battery}
            co2={co2}
            temperature={temperature}
            humidity={humidity}
            pm25={pm25}
            voc={voc}
            faults={faults}
            thresholds={thresholds}
            envThresholds={envThresholds}
            started={started}
            onPressure={handlePressure}
            onAirflow={handleAirflow}
            onMains={handleMains}
            onBattery={handleBattery}
            onCo2={handleCo2}
            onTemperature={handleTemperature}
            onHumidity={handleHumidity}
            onPm25={handlePm25}
            onVoc={handleVoc}
            onStart={handleStart}
            onReset={handleReset}
          />
        )}
        {sensorGrid}
        {powerGrid}
        {envGrid}
        <TrendsCard
          history={view.history}
          chart={view.chart}
          badge={view.badge}
          empty={view.empty}
        />
        {alertsPanel}
      </>
    );
  } else if (activeNav === "faults") {
    page = (
      <>
        {alertsPanel}
        <EventsPanel
          events={view.events}
          title={view.eventTitle}
          sourceBadge={view.sourceBadge}
        />
      </>
    );
  } else if (activeNav === "settings") {
    page = (
      <>
        <LiveSettingsCard />
        <SettingsPanel
          thresholds={thresholds}
          envThresholds={envThresholds}
          onThreshold={handleThreshold}
          onEnvThreshold={handleEnvThreshold}
          onReset={handleReset}
        />
      </>
    );
  } else {
    page = (
      <>
        {statusCard}
        {sensorGrid}
        {powerGrid}
        {envGrid}
        <TrendsCard
          history={view.history}
          chart={view.chart}
          badge={view.badge}
          empty={view.empty}
          onOpenLive={() => setActiveNav("live")}
        />
        <div className="panel-grid">
          {alertsPanel}
          <EventsPanel
            events={view.events}
            title="Recent Events"
            limit={5}
            sourceBadge={view.sourceBadge}
          />
        </div>
      </>
    );
  }

  const meta = PAGES[activeNav];

  let chipText = "SIMULATED DATA";
  let chipTone = "sim";
  if (isLive) {
    if (telemetry === "live") {
      chipText = "LIVE WOKWI DATA";
      chipTone = "live";
    } else {
      chipText = "LIVE MODE: NO FRESH DATA";
      chipTone = "warn";
    }
  }

  return (
    <div className="app-shell">
      <Sidebar
        activeId={activeNav}
        onSelect={setActiveNav}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        alertCount={view.alerts.length}
      />

      <div className="main">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="icon-button menu-button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={20} />
            </button>
            <div>
              <h1 className="page-title">{meta.title}</h1>
              <p className="page-subtitle">{meta.subtitle}</p>
            </div>
          </div>
          <div className="topbar-right">
            <span className="chip chip-sim" data-tone={chipTone}>
              <FlaskConical size={14} />
              {chipText}
            </span>
          </div>
        </header>

        <main className="content">
          <ModeBar
            mode={mode}
            onMode={setMode}
            conn={conn}
            telemetry={telemetry}
            ageSeconds={ageSeconds}
            source={liveReading ? liveReading.source : "unknown"}
          />
          {page}
          <footer className="disclaimer">
            <Info size={14} />
            <span>Educational simulation only — not for clinical use.</span>
          </footer>
        </main>
      </div>
    </div>
  );
}

export default App;