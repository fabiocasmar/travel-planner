export function groupRouteStops(stops){
 const groups=new Map();
 stops.forEach((stop,index)=>{
  if(!Number.isFinite(stop.lat)||!Number.isFinite(stop.lng))return;
  const key=stop.lat.toFixed(5)+','+stop.lng.toFixed(5);
  if(!groups.has(key))groups.set(key,{lat:stop.lat,lng:stop.lng,indices:[]});
  groups.get(key).indices.push(index);
 });
 return [...groups.values()];
}

export function completeRouteUrl(day,base){
 const url=new URL(base);url.hash='/route/'+day;return url.href;
}
