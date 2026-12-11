import path from 'node:path';

export const serviceLabel='local.everbuddy';
export const legacyServiceLabel='local.slo-buddy';
export const legacyServiceLabels=[legacyServiceLabel,'local.agent-july'];

export function matchesServiceDefinition(value,{root,node}){
 return value?.Label===serviceLabel&&value.WorkingDirectory===root&&Array.isArray(value.ProgramArguments)&&value.ProgramArguments.length===2&&value.ProgramArguments[0]===node&&value.ProgramArguments[1]===path.join(root,'src/main.mjs');
}
export function matchesLoadedService(text,{root,node}){
 if(typeof text!=='string')return false;
 const program=text.match(/^\s*program = (.*)$/m)?.[1],working=text.match(/^\s*working directory = (.*)$/m)?.[1],block=text.match(/^\s*arguments = \{\s*\n([\s\S]*?)^\s*\}/m)?.[1];
 const args=block?.split('\n').map(line=>line.trim()).filter(Boolean);
 return program===node&&working===root&&args?.length===2&&args[0]===node&&args[1]===path.join(root,'src/main.mjs');
}
