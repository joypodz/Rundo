import type {SqliteTunnelStore} from '@rundo/db/tunnel-store';
import {makeStoredTunnelRoutes} from './tunnel-routes.ts';

/** Compatibility entry point; store owns pairing and scope checks. */
export const makeSqliteTunnelRoutes=(store:SqliteTunnelStore)=>makeStoredTunnelRoutes(store);
