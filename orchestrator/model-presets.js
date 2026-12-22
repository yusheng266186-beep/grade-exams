'use strict';
// Shared by the CLI, the offline desktop renderer and the handbook.
const modelPresets=(()=>{
  const ALLOWED_EFFORTS=Object.freeze(['high','xhigh','max']);
  function allowedEfforts(values){
    if(values===undefined)return ['high'];
    return ALLOWED_EFFORTS.filter(k=>Array.isArray(values)&&values.includes(k));
  }
  const high=['high'],deep=['high','xhigh'],strong=['high','max'],all=ALLOWED_EFFORTS;
  const model=(name,cliId,efforts,credits=null)=>({name,cliId,efforts:allowedEfforts(efforts),credits});
  const BUILTIN_MODELS={
    doubao:[
      model('DeepSeek V4.1 Flash','person-deepseek-v4-1-flash-261017',all),
      model('DeepSeek V4 Pro','person-deepseek-v4-pro-ga-260813',all),
      model('GLM 5.4','person-glm-5-4',strong),
      model('GLM 5.3','person-glm-5-3-261111',strong),
      model('GLM 5.3 Flash','person-glm-5-3-flash-261111',strong),
      model('Qwen 4 Max','person-qwen4-max',deep),
      model('Qwen 3.8 Max','person-qwen3-8-max',deep),
      model('Qwen 3.8 Flash','person-qwen3-8-flash',deep),
      model('Kimi K3.1 Pro','person-kimi-k3-1-pro-261111',all),
      model('Kimi K3.1 Pro 高速','person-kimi-k3-1-pro-highspeed-261111',all),
      model('Kimi K3','person-kimi-k3-261111',all),
      model('MiniMax M4','person-minimax-m4',all),
      model('MiniMax M4 高速','person-minimax-m4-highspeed',all),
      model('MiMo V2.6 Pro','person-mimo-v2-6-pro',high),
      model('MiMo V2.6 Flash','person-mimo-v2-6-flash',high),
      model('Step 5','person-step-5',all),
      model('豆包 2.2 Turbo','seed-2-2-preview',high),
      model('Doubao 2.1 Pro','5',high),
      model('Doubao 2.1 Turbo','4',high),
      model('豆包 2.1 Lite','seed-lite-7b',high)
    ],
    codebuddy:[
      model('DeepSeek V4.1 Flash','deepseek-v4.1-flash',strong,0.11),
      model('DeepSeek V4 Pro','deepseek-v4-pro',deep,0.51),
      model('GLM 5.3 Flash','glm-5.3-flash',strong,0.08),
      model('GLM 5.3','glm-5.3',strong,0.69),
      model('GLM 5.2','glm-5.2',deep,0.79),
      model('Hy4','hy4std',high,0.29),
      model('Hy4 (免费)','hy4free',high,0),
      model('Hy3','hy3',deep,0),
      model('Hy3-X','hy3-x',deep,0.05),
      model('Kimi K3.1 Pro','kimi-k3.1-pro',strong,0.97),
      model('Kimi K3','kimi-k3-1',deep,1.62),
      model('Kimi K2.8 Preview','kimi-k2.8-preview',strong,0.77),
      model('MiniMax M3.1 Flash','minimax-m3.1-flash',all,0.08),
      model('MiniMax M2.7','minimax-m2.7',deep,0.19),
      model('Step 5 Preview','step-5-preview',high,0.33),
      model('Xiaomi MiMo V2.6 Pro','mimo-v2.6-pro',deep,0.13),
      model('Space-Bunny','space-bunny',all,0.08),
      // Older jobs must still resolve both IDs even when ACP omits them.
      model('GLM 5.4','glm-5.4',strong),
      model('GLM 5.3 FlashX','glm-5.3-flashx',strong)
    ]
  };
  return {ALLOWED_EFFORTS,allowedEfforts,BUILTIN_MODELS};
})();
if(typeof module!=='undefined')module.exports=modelPresets;
