// Reconstructed excerpt for a validated forecast and outing context.
export function layersFor(context, forecast) {
  const outing = forecast?.outing;
  const low = outing?.apparentLow ?? forecast?.apparentLow;
  const high = outing?.apparentHigh ?? forecast?.apparentHigh;
  const start = outing?.apparentStart ?? low;
  const conditions = outing?.conditions ?? [forecast.icon];
  const rain = conditions.includes('rain') || conditions.includes('storm');
  const snow = conditions.includes('snow');
  const precipitationLikely = (outing?.precipitationProbability ?? forecast.precipitationProbability) >= 60;
  const wet = rain || snow || precipitationLikely;
  const longOutdoor = context.waterfront || context.parade || context.evening || context.outdoors;
  const exposed = longOutdoor && (context.waterfront || (outing?.windSpeed ?? forecast.windSpeed) >= 25 || rain || snow);
  const warm = low >= 16 && high >= 20;
  const wearBelow = longOutdoor ? 9 : 8;
  const carryBelow = exposed ? 13 : 11;

  function layers(coldMargin) {
    let coat = 'Not needed';
    if (start < wearBelow + coldMargin) coat = 'Wear at departure';
    else if (low < carryBelow + coldMargin) coat = 'Pack it';
    return {
      coat,
      sweater: warm ? 'Pack it' : 'Yes',
      thermal: 'Wear as a base layer',
    };
  }

  let rainPants = 'Not needed';
  if (rain) {
    rainPants = 'Wear for rain';
  } else if (precipitationLikely && !snow) {
    rainPants = 'Pack it';
  }

  return {
    mode: 'forecast',
    adults: layers(0),
    child: layers(1),
    rainPants,
  };
}
