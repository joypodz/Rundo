/**
 * Invoke this after MSW starts. Preserve each HTTPS caller's exact path, headers,
 * body and options, but only expose loopback URLs to the intercepted transport.
 * Host mismatches fail before MSW; no fixture can send data to a real provider.
 */
export function mapFixtureOrigins(origins:ReadonlyMap<string,string>){
  const intercept=globalThis.fetch;
  const mapped:typeof globalThis.fetch=(input,init)=>{
    if(typeof input!=='string'&&!(input instanceof URL))throw Error('Expected a test URL');
    const request=new URL(input),target=origins.get(request.origin);
    if(!target||!/^http:\/\/127\.0\.0\.1:\d+$/.test(target))
      throw Error('Unexpected fixture request origin');
    return intercept(target+request.pathname+request.search,init);
  };
  globalThis.fetch=mapped;
  return ()=>{if(globalThis.fetch===mapped)globalThis.fetch=intercept;};
}
