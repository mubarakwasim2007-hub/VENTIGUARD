const LIVE_RANGE = { min: 0, max: 4095 };
const BATTERY_RANGE = { min: 0, max: 100 };
const MAX_PAYLOAD_CHARS = 1024;

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

export { LIVE_RANGE };

/**
 * Validates one MQTT payload. Returns { ok: true, data } or { ok: false, reason }.
 * Expected shape: {"pressure":4095,"airflow":2094,"faults":1,"source":"wokwi",
 *                  "mainsPower":true,"batteryPercent":87,"co2":650,
 *                  "temperature":23.5,"humidity":48,"pm25":12,"voc":80}
 * mainsPower, batteryPercent, co2, temperature, humidity, pm25 and voc are all
 * optional. Older messages without them are accepted, and the fields are
 * reported as null.
 */
export function parseTelemetry(payload) {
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
