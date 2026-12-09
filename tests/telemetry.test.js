import assert from "node:assert/strict";
import { test } from "node:test";

import { LIVE_RANGE, parseTelemetry } from "../src/lib/telemetry.js";

const encode = (value) =>
  new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));

test("exports the live raw-count range", () => {
  assert.deepEqual(LIVE_RANGE, { min: 0, max: 4095 });
});

test("accepts the required channels and defaults optional fields", () => {
  const result = parseTelemetry(encode({ pressure: 900, airflow: 1200 }));

  assert.equal(result.ok, true);
  assert.deepEqual(result.data, {
    pressure: 900,
    airflow: 1200,
    faults: 0,
    mainsPower: null,
    batteryPercent: null,
    co2: null,
    temperature: null,
    humidity: null,
    pm25: null,
    voc: null,
    source: "unknown",
  });
});

test("accepts a complete telemetry payload", () => {
  const result = parseTelemetry(
    encode({
      pressure: 1800,
      airflow: 1200,
      faults: 12,
      source: "wokwi",
      mainsPower: true,
      batteryPercent: 87,
      co2: 650,
      temperature: 23.5,
      humidity: 48,
      pm25: 12,
      voc: 80,
    })
  );

  assert.equal(result.ok, true);
  assert.equal(result.data.faults, 12);
  assert.equal(result.data.source, "wokwi");
  assert.equal(result.data.batteryPercent, 87);
  assert.equal(result.data.co2, 650);
});

test("accepts omitted and null optional sensor fields", () => {
  const result = parseTelemetry(
    encode({
      pressure: 0,
      airflow: 4095,
      mainsPower: null,
      batteryPercent: null,
      co2: null,
      temperature: null,
      humidity: null,
      pm25: null,
      voc: null,
    })
  );

  assert.equal(result.ok, true);
  assert.equal(result.data.pressure, 0);
  assert.equal(result.data.airflow, 4095);
  assert.equal(result.data.mainsPower, null);
  assert.equal(result.data.voc, null);
});

const invalidPayloads = [
  ["malformed JSON", "{not-json"],
  ["a JSON array", []],
  ["a missing pressure value", { airflow: 100 }],
  ["a missing airflow value", { pressure: 100 }],
  ["pressure below the accepted range", { pressure: -1, airflow: 100 }],
  ["pressure above the accepted range", { pressure: 4096, airflow: 100 }],
  ["airflow above the accepted range", { pressure: 100, airflow: 4096 }],
  ["a non-integer fault mask", { pressure: 100, airflow: 100, faults: 1.5 }],
  ["a non-boolean mains state", { pressure: 100, airflow: 100, mainsPower: "on" }],
  ["a battery percentage above 100", { pressure: 100, airflow: 100, batteryPercent: 101 }],
  ["humidity outside 0–100", { pressure: 100, airflow: 100, humidity: 101 }],
  ["a negative CO2 value", { pressure: 100, airflow: 100, co2: -1 }],
  ["a non-numeric temperature", { pressure: 100, airflow: 100, temperature: "warm" }],
  ["a negative PM2.5 value", { pressure: 100, airflow: 100, pm25: -1 }],
  ["a negative VOC value", { pressure: 100, airflow: 100, voc: -1 }],
];

for (const [description, payload] of invalidPayloads) {
  test(`rejects ${description}`, () => {
    const result = parseTelemetry(encode(payload));
    assert.equal(result.ok, false);
    assert.equal(typeof result.reason, "string");
  });
}

test("rejects payloads larger than 1,024 characters", () => {
  const result = parseTelemetry(encode(" ".repeat(1025)));
  assert.equal(result.ok, false);
  assert.match(result.reason, /too large/i);
});
