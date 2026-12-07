export function groupIdeas(items, state) {
 const pendingByArea = new Map(), unconfirmed = [];
 for (const item of items) {
  if (!item?.name || item.activityIds?.some(id => state.activities?.[id] === 'done')) continue;
  if (item.status === 'unconfirmed') {
   unconfirmed.push(item);
  } else {
   const area = item.area || 'Other places';
   if (!pendingByArea.has(area)) pendingByArea.set(area, []);
   pendingByArea.get(area).push(item);
  }
 }
 return { pendingByArea, unconfirmed };
}

export function closeTrip(all, reference, ceiling) {
 const difference = all.total - reference;
 const marginLeft = ceiling - all.total;
 return { difference, marginLeft };
}
