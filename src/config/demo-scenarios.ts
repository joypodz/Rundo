export const scenarios = ['success','slow','failure','timeout','approval'] as const;
export type Scenario = typeof scenarios[number];
export const mockName = (scenario:Scenario) => scenario==='success'?'demo':'demo-'+scenario;
export const isScenario=(value:unknown):value is Scenario=>typeof value==='string' && (scenarios as readonly string[]).includes(value);
export const scenarioFor=(name:string):Scenario|undefined=>scenarios.find(s=>mockName(s)===name);
