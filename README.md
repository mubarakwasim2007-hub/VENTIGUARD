# VentiGuard — Ventilator Fault Monitoring Dashboard

[![CI](https://github.com/mubarakwasim2007-hub/VENTIGUARD/actions/workflows/ci.yml/badge.svg)](https://github.com/mubarakwasim2007-hub/VENTIGUARD/actions/workflows/ci.yml)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=20232A)
![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)
![MQTT](https://img.shields.io/badge/Transport-MQTT%20over%20WSS-660066)

**VentiGuard** is an educational web dashboard for monitoring simulated ventilator, power, and environmental telemetry. It supports a live Wokwi/ESP32 data stream over MQTT and a standalone local simulation mode.

> [!IMPORTANT]
> **Educational simulation only — not for clinical use.** VentiGuard is not a medical device, has not been clinically validated, and must not be connected to or used to monitor a real patient. Its demo thresholds and alerts are not clinical limits or medical advice.

## What it does

- **Two operating modes:** Live Wokwi telemetry and a local simulation that runs without external hardware.
- **Nine telemetry channels:** respiratory mechanics, power status, and environmental readings.
- **Live connection state:** distinguishes connecting, disconnected, waiting for the first message, receiving data, and stale telemetry.
- **Trend visualization:** plots accepted live or simulated samples.
- **Fault events:** displays current simulated threshold violations or fault flags reported by the device, along with an event history.
- **Adjustable simulation limits:** lets you explore how changing readings and thresholds affect simulated alerts.

## Dashboard sections

| Section | Purpose |
| --- | --- |
| **Overview** | Overall mode and connection status, nine sensor cards, trend preview, active-alert count, and recent events. |
| **Live Monitoring** | Live trend charts, connection details, telemetry counters, and local simulation controls. |
| **Fault Events** | Active alerts and the event history for the selected data mode. |
| **Simulation Settings** | Adjustable demo thresholds and MQTT connection details. |

## Operating modes

### Live Wokwi

The browser connects to an MQTT broker over secure WebSockets (WSS) and subscribes to:

`ventiguard/demo01/telemetry`

Default dashboard broker URL:

`wss://mqtt-dashboard.com:8884/mqtt`

The ESP32/Wokwi publisher must connect to the same broker and publish valid JSON to the exact topic. The dashboard can show **WAITING FOR TELEMETRY** after the broker connects; this is expected until the first valid payload is received. It changes to a stale-data warning when no valid message arrives for more than five seconds.

The browser uses MQTT over WebSockets. The microcontroller may use the broker's supported MQTT device transport, but it must publish to the same broker and topic.

### Local Simulation

Use the mode selector to generate readings within the dashboard. Sliders and controls update the local charts and evaluate the configurable demo thresholds. This mode does not require Wokwi, an ESP32, or an MQTT message stream.

## Telemetry contract

The parser accepts a JSON object up to 1,024 characters. The keys are case-sensitive.

### Example payload

```json
{
  "pressure": 1800,
  "airflow": 1200,
  "faults": 0,
  "source": "wokwi",
  "mainsPower": true,
  "batteryPercent": 87,
  "co2": 650,
  "temperature": 23.5,
  "humidity": 48,
  "pm25": 12,
  "voc": 80
}
```

### Fields

| JSON key | Required? | Type / accepted value | Dashboard meaning |
| --- | --- | --- | --- |
| `pressure` | Yes | Number, 0–4095 | Airway-pressure sensor raw ADC counts in live mode. |
| `airflow` | Yes | Number, 0–4095 | Airflow sensor raw ADC counts in live mode. |
| `faults` | No | Non-negative integer; defaults to `0` | Device-reported fault bitmask. |
| `source` | No | String | Source label, for example `wokwi`. |
| `mainsPower` | No | Boolean or `null` | Mains-power state. |
| `batteryPercent` | No | Integer, 0–100, or `null` | Backup-battery percentage. |
| `co2` | No | Non-negative number or `null` | CO₂ concentration in ppm. |
| `temperature` | No | Finite number or `null` | Temperature in °C. |
| `humidity` | No | Number, 0–100, or `null` | Relative humidity in % RH. |
| `pm25` | No | Non-negative number or `null` | PM2.5 concentration in µg/m³. |
| `voc` | No | Non-negative number or `null` | VOC / gas reading in ppb. |

Only `pressure` and `airflow` are required by the current parser. The other fields may be omitted or sent as `null`; unavailable values are shown as unavailable in the dashboard. Live pressure and airflow are plotted as **raw counts**, not converted clinical units. The local simulator uses demo units such as cmH₂O and L/min; do not compare those simulated values directly with raw live counts.

See [docs/telemetry-schema.md](docs/telemetry-schema.md) for the full validation rules and fault-bit table.

## Fault bitmask

The optional `faults` field is an integer bitmask. Combine multiple active flags with bitwise OR.

| Decimal value | Flag | Meaning |
| ---: | --- | --- |
| 1 | `HIGH_PRESSURE` | High airway-pressure flag |
| 2 | `LOW_PRESSURE` | Low airway-pressure flag |
| 4 | `LOW_AIRFLOW` | Low-airflow flag |
| 8 | `MAINS_FAILURE` | Mains-power failure |
| 16 | `LOW_BATTERY` | Low backup battery |
| 32 | `CRITICAL_BATTERY` | Critically low backup battery |
| 64 | `HIGH_CO2` | High CO₂ |
| 128 | `TEMP_EXTREME` | Extreme temperature |
| 256 | `HIGH_HUMIDITY` | High humidity |
| 512 | `HIGH_PM25` | High PM2.5 |
| 1024 | `HIGH_VOC` | High VOC / gas level |

For example, `faults: 12` sets bits 8 and 4 (mains failure and low airflow). In live mode, the dashboard interprets the fault flags supplied by the device; it does not infer all live faults from the raw sensor counts.

## Local simulation defaults

The local simulator starts with these configurable demonstration limits:

| Reading | Default demo limit |
| --- | --- |
| Airway pressure | 5–35 cmH₂O |
| Airflow | Minimum 20 L/min |
| Backup battery | Warning below 25%; critical below 10% |
| CO₂ | Maximum 1,500 ppm |
| Temperature | 15–35 °C |
| Humidity | Maximum 70% RH |
| PM2.5 | Maximum 35 µg/m³ |
| VOC | Maximum 500 ppb |

These are software demonstration values only. They must not be interpreted as safe operating ranges, ventilator specifications, or clinical alarm settings.

## Getting started

### Requirements

- Node.js **20.19+** or **22.12+**
- npm (bundled with Node.js)
- A modern browser

### Install and run

```bash
git clone https://github.com/mubarakwasim2007-hub/VENTIGUARD.git
cd VENTIGUARD
npm ci
npm run dev
```

Open the local URL printed by Vite in the terminal.

### Optional MQTT configuration

The defaults are defined in `src/App.jsx`. To override them locally, copy the example file:

**PowerShell**
```powershell
Copy-Item .env.example .env.local
```

**macOS / Linux**
```bash
cp .env.example .env.local
```

Then edit `.env.local` as needed:

| Variable | Purpose |
| --- | --- |
| `VITE_MQTT_URL` | MQTT broker WebSocket URL. |
| `VITE_MQTT_TOPIC` | Subscription topic. |
| `VITE_MQTT_USERNAME` | Optional broker username. |
| `VITE_MQTT_PASSWORD` | Optional broker password. |

Vite embeds `VITE_*` variables in the browser bundle. **They are visible to anyone who can load the deployed app and are not a secure place for secrets.** Use only public/demo-scoped broker credentials. Never use a privileged, personal, or production credential in this frontend. Credentials previously committed to Git should be treated as exposed and rotated; deleting them from the latest version does not remove them from Git history.

## Quality checks

Run the same checks used by the GitHub Actions workflow:

```bash
npm test
npm run lint
npm run build
npm run preview
```

The `npm test` command runs the telemetry parser tests with Node's built-in test runner. The production build is written to `dist/`. The CI workflow runs tests, lint, and the production build on branch pushes and pull requests targeting `main`.

## Repository layout

```text
VENTIGUARD/
├── .github/
│   └── workflows/
│       └── ci.yml
├── docs/
│   └── telemetry-schema.md
├── public/
│   ├── favicon.svg
│   └── icons.svg
├── src/
│   ├── App.jsx
│   ├── App.css
│   ├── index.css
│   └── main.jsx
├── .env.example
├── index.html
├── package.json
└── vite.config.js
```

The current dashboard UI, MQTT lifecycle, local simulation, and alert logic are primarily implemented in `src/App.jsx`.

## Troubleshooting

- **Broker connected, but still waiting:** broker connection and telemetry reception are separate. Confirm the firmware is publishing to the exact topic and broker.
- **Messages are ignored:** `pressure` and `airflow` must be finite JSON numbers between 0 and 4095. Confirm the payload is a JSON object and stays within the parser's 1,024-character limit.
- **A sensor card shows no value:** optional telemetry fields may be omitted or `null`; publish the relevant key to display that channel.
- **Telemetry becomes stale:** the dashboard marks the feed stale after five seconds without a valid message. Check the publisher loop, broker connection, and topic.
- **The broker requires authentication:** configure the optional MQTT variables with demo-only credentials. Remember that frontend credentials are public.

## Scope and limitations

This repository contains the React dashboard. The Wokwi project and ESP32 publishing firmware are maintained separately and must implement the telemetry contract above. The dashboard is an educational prototype: it is not safety-certified, clinically validated, or suitable for patient monitoring or treatment decisions.
