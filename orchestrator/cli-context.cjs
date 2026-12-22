'use strict';
// One private context per short-lived desktop worker. Never put keys in argv,
// process.env, exchange packets, prompt text, or returned account metadata.
const overrides=/^CODEBUDDY_(?:API_KEY|AUTH_TOKEN|BASE_URL|INTERNET_ENVIRONMENT|CONFIG_DIR|CUSTOM_HEADERS)$/i;
const cleanEnv=env=>Object.fromEntries(Object.entries(env).filter(([k])=>!overrides.test(k)));
let context,sink;
function configure(ctx,onUsage){context=ctx;sink=onUsage;}
function cliEnv(engine,env=process.env){
  if((!context||context.standalone) && engine==='codebuddy')return env; // standalone commander
  const clean=cleanEnv(env);
  return engine==='codebuddy'&&context?.authMode==='api'?{...clean,...context.env}:clean;
}
function publicInfo(){
  if(!context)return {};
  const {profileId,authMode,switchedAt,serviceRoute}=context;
  return {profileId,authMode,switchedAt,serviceRoute};
}
function removeSecret(text){
  for(const key of [context?.env?.CODEBUDDY_API_KEY,process.env.CODEBUDDY_API_KEY,process.env.CODEBUDDY_AUTH_TOKEN]){
    if(key&&typeof text==='string')text=text.replaceAll(key,'[REDACTED]');
  }
  return text;
}
function report(data){
  if(sink)return sink(data);
  if(context && process.connected)process.send({type:'usage',data},()=>{});
}
module.exports={configure,cleanEnv,cliEnv,publicInfo,removeSecret,report};
