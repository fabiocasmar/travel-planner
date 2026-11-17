const descriptions = {
  0:'sun', 1:'sun',
  2:'cloud', 3:'cloud',
  45:'fog', 48:'fog',
  51:'rain', 53:'rain', 55:'rain',
  56:'rain', 57:'rain',
  61:'rain', 63:'rain', 65:'rain',
  66:'rain', 67:'rain',
  71:'snow', 73:'snow', 75:'snow',
  77:'snow', 80:'rain',
  81:'rain', 82:'rain',
  85:'snow', 86:'snow',
  95:'storm', 96:'storm',
  97:'storm', 99:'storm',
};

export function outingWeather(payload, date, startHour, endHour) {
  const hourly = payload.hourly;
  const time = hourly?.time;
  if (!Array.isArray(time)) return undefined;
  const indices = [];
  for (let hour = startHour; hour <= endHour; hour++) {
    // The request uses destination time, so the provider returns local clock times.
    const timestamp = `${date}T${String(hour).padStart(2,'0')}:00`;
    const index = time.indexOf(timestamp);
    if (index < 0 || time.indexOf(timestamp, index + 1) !== -1) return undefined;
    indices.push(index);
  }
  function readings(key, unit, min=-Infinity, max=Infinity) {
    const series = hourly[key];
    if (payload.hourly_units?.[key] !== unit || !Array.isArray(series) || series.length !== time.length) return undefined;
    const values = indices.map(index => series[index]);
    return values.every(value => Number.isFinite(value) && value >= min && value <= max) ? values : undefined;
  }
  const temperature = readings('apparent_temperature', '°C');
  if (!temperature) return undefined;
  const precipitation = readings('precipitation_probability', '%', 0, 100);
  const wind = readings('wind_speed_10m', 'km/h', 0);
  const codes = readings('weather_code', 'wmo code', 0, 99);
  return {
    apparentLow:Math.min(...temperature),
    apparentHigh:Math.max(...temperature),
    apparentStart:temperature[0],
    startHour,
    endHour,
    ...(precipitation ? {precipitationProbability:Math.max(...precipitation)} : {}),
    ...(wind ? {windSpeed:Math.max(...wind)} : {}),
    ...(codes?.every(code => Object.hasOwn(descriptions,code)) ? {
      conditions:[...new Set(codes.map(code => descriptions[code]))],
      freezingPrecipitation:codes.some(code => [56,57,66,67].includes(code)),
    } : {}),
  };
}
