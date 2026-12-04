function activeActivities(day) {
 return day.activities.filter(activity => activity.archived !== true);
}

export function activeOverviewStops(day) {
 const stops = day.fullRoute?.stops || [];
 const archived = day.activities.filter(activity => activity.archived === true);
 if (!archived.length) return stops;
 const active = activeActivities(day);
 const matches = (stop, activity) => {
  if (stop.activityId) return stop.activityId === activity.id;
  if (stop.pointId && activity.pointId) return stop.pointId === activity.pointId;
  return stop.label === activity.title && stop.lat === activity.coordinates?.lat && stop.lng === activity.coordinates?.lng;
 };
 return stops.filter(stop => !archived.some(activity => matches(stop, activity)) || active.some(activity => matches(stop, activity)));
}
