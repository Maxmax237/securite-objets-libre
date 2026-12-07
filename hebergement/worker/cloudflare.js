import {respond} from './index.js';

function unavailable(message,status) {
  return new Response(message,{status,headers:{'Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8'}});
}

export default {
  async fetch(request,env,ctx) {
    // Cloudflare supplies this context after applying Access to the Worker.
    if (!ctx?.access?.aud) return unavailable('Connexion Cloudflare Access requise.',403);
    if (!env.DB || !env.POSITION_KEY) return unavailable('Configuration du service à terminer.',503);
    try {
      // Balises have a per-object write secret and a machine policy at the gateway.
      if (request.method==='POST' && new URL(request.url).pathname==='/api/fix')
        return respond(request,env,'cloudflare',null);
      const identity=await ctx.access.getIdentity();
      if (!identity?.email || !identity.user_uuid) return unavailable('Compte personnel requis.',403);
      return respond(request,env,'cloudflare','cf:'+identity.user_uuid);
    } catch {
      return unavailable('Connexion au compte temporairement indisponible.',503);
    }
  }
};
