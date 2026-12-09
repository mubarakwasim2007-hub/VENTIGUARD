# VentiGuard telemetry schema

This document defines the JSON contract currently validated by `src/App.jsx`.

> **Safety:** This protocol is for educational simulation only. It is not a medical-device interface specification and must not be used for clinical monitoring.

## MQTT subscription

| Setting | Value |
| --- | --- |
| Default dashboard URL | `wss://mqtt-dashboard.com:8884/mqtt` |
| Topic | `ventiguard/demo01/telemetry` |
| Transport in browser | MQTT over secure WebSockets (WSS) |
| Stale-data timeout | 5 seconds |
| Maximum accepted message size | 1,024 characters |
| Live trend history | Latest 40 accepted samples |

The broker URL and topic can be overridden with `VITE_MQTT_URL` and `VITE_MQTT_TOPIC`. The publisher and dashboard must use the same broker and exact topic.

## JSON example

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

## Validation rules

- The payload must decode to a JSON object, not an array, scalar, or `null`.
- `pressure` and `airflow` are required finite numbers from 0 through 4095.
- `faults`, when present, must be a non-negative integer. If omitted, it defaults to zero.
- `source` is optional. The dashboard uses `unknown` when it is absent or not a non-empty string.
- `mainsPower` is optional and must be a boolean or `null`.
- `batteryPercent` is optional and must be an integer from 0 through 100, or `null`.
- `co2`, `pm25`, and `voc` are optional non-negative finite numbers, or `null`.
- `temperature` is an optional finite number, or `null`.
- `humidity` is an optional finite number from 0 through 100, or `null`.
- An omitted or `null` optional value is treated as not reported.
- The dashboard ignores messages on topics other than the configured subscription topic and rejects invalid payloads.

### Live units

The live pressure and airflow values are raw sensor counts (0–4095). The dashboard does not calibrate or convert these values into cmH₂O or L/min. Environmental channels are displayed using their documented units: ppm, °C, % RH, µg/m³, and ppb.

## Fault flags

The `faults` integer is a bitmask. Set multiple flags by OR-ing their values.

| Value | Constant | Description |
| ---: | --- | --- |
| 1 | `HIGH_PRESSURE` | High airway pressure |
| 2 | `LOW_PRESSURE` | Low airway pressure |
| 4 | `LOW_AIRFLOW` | Low airflow |
| 8 | `MAINS_FAILURE` | Mains-power failure |
| 16 | `LOW_BATTERY` | Low backup battery |
| 32 | `CRITICAL_BATTERY` | Critical backup-battery level |
| 64 | `HIGH_CO2` | High CO₂ |
| 128 | `TEMP_EXTREME` | Extreme temperature |
| 256 | `HIGH_HUMIDITY` | High humidity |
| 512 | `HIGH_PM25` | High PM2.5 |
| 1024 | `HIGH_VOC` | High VOC / gas level |

Example: `8 | 4 = 12` reports mains failure and low airflow simultaneously.

In live mode, active device faults are derived from this bitmask. Numeric telemetry values are displayed and trended, but the live dashboard does not independently evaluate all local-simulation thresholds against raw device counts.

## Firmware checklist

1. Connect the device to the same MQTT broker used by the dashboard.
2. Publish to `ventiguard/demo01/telemetry` (or the configured topic).
3. Send a JSON object with numeric `pressure` and `airflow` values in the 0–4095 range.
4. Include the optional fields when available, using the exact case-sensitive keys above.
5. Publish the `faults` bitmask as a non-negative integer.
6. Confirm the dashboard receives a valid message; a successful broker connection alone does not mean telemetry is flowing.

This repository contains the dashboard, not the Wokwi firmware. Keep the publishing sketch's field names and fault-bit definitions synchronized with this document.
