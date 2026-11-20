function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
}

// Compare two already sanitized drafts. No publisher or access tokens are included.
export function previewChanges(original, edited) {
  function check(ok, reason) {
    if (!ok) throw new Error(reason);
  }
  const changes = [];
  function visit(a,b,path) {
    if (same(a,b)) return;
    if (Array.isArray(a) && Array.isArray(b) && a.length===b.length) {
      a.forEach((item,i)=>visit(item,b[i],[...path,i]));
    } else if (a && b && typeof a==='object' && typeof b==='object' && !Array.isArray(a) && !Array.isArray(b)) {
      check(Object.keys(a).every(k=>Object.hasOwn(b,k)), 'Keep all fields in the itinerary schema.');
      for (const [key,value] of Object.entries(b)) {
        if (Object.hasOwn(a,key)) visit(a[key],value,[...path,key]);
        else changes.push({path:[...path,key],before:null,after:value,create:true});
      }
    } else changes.push({path,before:a,after:b});
  }
  visit(original.guide,edited.guide,[]);
  return changes;
}
