import path from 'node:path';

export const serviceLabel='local.everbuddy';
export const legacyServiceLabel='local.slo-buddy';
export const legacyServiceLabels=[legacyServiceLabel,'local.agent-july'];

export function matchesServiceDefinition(value,{root,node}){
 return value?.Label===serviceLabel&&value.WorkingDirectory===root&&Array.isArray(value.ProgramArguments)&&value.ProgramArguments.length===2&&value.ProgramArguments[0]===node&&value.ProgramArguments[1]===path.join(root,'src/main.mjs');
}
