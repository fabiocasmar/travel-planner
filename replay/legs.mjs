export const routeModes = Object.freeze({
 walking:{label:'Walking',icon:'walk',color:'#42775f',maps:'walking'},
 transit:{label:'Subway / bus',icon:'train',color:'#5b6e9a',maps:'transit'},
 taxi:{label:'Car',icon:'car',color:'#ac7936',maps:'driving'},
});

export function legDirections(route,leg){
 const from=route.stops[leg.from],to=route.stops[leg.to];
 if(!from||!to)return null;
 const mode=routeModes[leg.mode]?.maps;
 if(!mode||!from.address||!to.address)return null;
 const params=new URLSearchParams({api:'1',origin:from.address,destination:to.address,travelmode:mode});
 return {url:'https://www.google.com/maps/dir/?'+params,label:'Open this leg in Google Maps'};
}
