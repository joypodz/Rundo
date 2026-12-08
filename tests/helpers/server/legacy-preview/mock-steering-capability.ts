import type {Driver,DriverCapabilities} from '../../../../apps/server/test-dependencies.ts';

export type PreviewDriverCapabilities=DriverCapabilities&Readonly<{mockSteering?:true}>;
type PreviewSteeringDriver=Driver&Readonly<{capabilities:PreviewDriverCapabilities;
  steerMock(executionId:string,requestId:string,instruction:string):Promise<void>}>;
/** Only the preview composition knows how its test drivers advertise this capability. */
export function previewSteeringDriver(driver:Driver):PreviewSteeringDriver|undefined{
  const candidate=driver as Partial<PreviewSteeringDriver>;
  return candidate.capabilities?.mockSteering===true&&typeof candidate.steerMock==='function'?
    driver as PreviewSteeringDriver:undefined;
}
