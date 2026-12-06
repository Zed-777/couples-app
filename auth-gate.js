// Sign-in screen for a single-owner app, built on auth-client.js (AppAuth).
// The app's own start-up code runs only after a valid owner session exists, and every
// database request goes through AppAuthGate.fetch so it carries the owner's JWT
// instead of only the public key. The screen is built with DOM APIs (no innerHTML).
(function(root){
  const doc=root.document;
  let client=null;
  let overlay=null;
  let reloadAfterSignIn=false;
  let pendingResolve=null;

  const STYLE=`
#app-auth-gate{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;
  padding:20px;background:#0f172a;color:#f1f5f9;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
#app-auth-gate[hidden]{display:none}
#app-auth-gate form{width:100%;max-width:360px;background:#1e293b;border:1px solid #334155;border-radius:14px;padding:24px}
#app-auth-gate h1{font-size:20px;margin:0 0 4px}
#app-auth-gate p{font-size:13px;color:#94a3b8;margin:0 0 16px}
#app-auth-gate label{display:block;font-size:12px;font-weight:600;color:#cbd5e1;margin:0 0 4px}
#app-auth-gate input[type=email],#app-auth-gate input[type=password]{width:100%;box-sizing:border-box;padding:10px 12px;margin:0 0 12px;
  border-radius:8px;border:1px solid #475569;background:#0f172a;color:#f1f5f9;font-size:15px}
#app-auth-gate .remember{display:flex;gap:8px;align-items:flex-start;font-size:12px;color:#cbd5e1;margin:0 0 14px;font-weight:400}
#app-auth-gate .remember input{margin-top:2px}
#app-auth-gate button{width:100%;padding:11px;border:0;border-radius:8px;background:#3b82f6;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
#app-auth-gate button:disabled{opacity:.6;cursor:default}
#app-auth-gate .error{display:none;background:rgba(239,68,68,.12);border:1px solid #ef4444;color:#fca5a5;border-radius:8px;padding:8px 10px;font-size:13px;margin:0 0 12px}
#app-auth-gate .error.show{display:block}`;

  function el(tag,props={},children=[]){
    const node=doc.createElement(tag);
    for(const [key,value] of Object.entries(props)){
      if(key==="text")node.textContent=value;
      else if(key in node&&key!=="for")node[key]=value;
      else node.setAttribute(key,value);
    }
    for(const child of children)node.appendChild(child);
    return node;
  }

  function buildOverlay(title){
    const style=el("style",{text:STYLE});
    doc.head.appendChild(style);
    const error=el("div",{className:"error",role:"alert",id:"app-auth-error"});
    const email=el("input",{type:"email",id:"app-auth-email",autocomplete:"username",required:true});
    const password=el("input",{type:"password",id:"app-auth-password",autocomplete:"current-password",required:true});
    const remember=el("input",{type:"checkbox",id:"app-auth-remember"});
    const submit=el("button",{type:"submit",id:"app-auth-submit",text:"Sign in"});
    const form=el("form",{id:"app-auth-form",noValidate:false},[
      el("h1",{text:`🔒 ${title}`}),
      el("p",{id:"app-auth-message",text:"Sign in with the owner account."}),
      error,
      el("label",{htmlFor:"app-auth-email",text:"Email"}),email,
      el("label",{htmlFor:"app-auth-password",text:"Password"}),password,
      el("label",{className:"remember",htmlFor:"app-auth-remember"},[remember,el("span",{id:"app-auth-remember-note",text:"Keep me signed in on this device"})]),
      submit
    ]);
    const container=el("div",{id:"app-auth-gate",role:"dialog","aria-modal":"true","aria-labelledby":"app-auth-message"},[form]);
    doc.body.appendChild(container);
    form.addEventListener("submit",onSubmit);
    return {root:container,form,error,email,password,remember,submit,message:form.querySelector("#app-auth-message")};
  }

  function showError(text){
    overlay.error.textContent=text;
    overlay.error.classList.toggle("show",Boolean(text));
  }

  function show(message,errorText=""){
    overlay.message.textContent=message||"Sign in with the owner account.";
    showError(errorText);
    overlay.root.hidden=false;
    overlay.submit.disabled=!client;
    try{overlay.email.focus();}catch{}
  }

  async function onSubmit(event){
    event.preventDefault();
    if(!client)return;
    const enteredPassword=overlay.password.value;
    overlay.password.value="";
    overlay.submit.disabled=true;
    showError("");
    try{
      await client.signInWithPassword(overlay.email.value,enteredPassword,{remember:overlay.remember.checked});
      if(reloadAfterSignIn){root.location.reload();return;}
      overlay.root.hidden=true;
      const resolve=pendingResolve;
      pendingResolve=null;
      if(resolve)resolve(client);
    }catch(failure){
      showError(failure?.message||"Sign-in failed.");
    }finally{
      overlay.submit.disabled=false;
    }
  }

  async function start({title,sessionKey,supabaseUrl,supabaseKey}){
    overlay=buildOverlay(title);
    overlay.root.hidden=true;
    try{
      client=new root.AppAuth.AuthClient({storage:root.sessionStorage,persistentStorage:root.localStorage,sessionKey});
      client.configure(supabaseUrl,supabaseKey);
    }catch(error){
      client=null;
      show("Sign-in is not available.",error?.message||"The app is not configured.");
      return new Promise(()=>{});
    }
    if(!client.supportsPersistentSession()){
      overlay.remember.disabled=true;
      overlay.root.querySelector("#app-auth-remember-note").textContent="This browser can only keep you signed in for this tab.";
    }
    let session=null;
    try{session=await client.restoreSession();}
    catch(error){
      show("Sign in with the owner account.",error?.message||"The saved sign-in could not be checked.");
      return new Promise(resolve=>{pendingResolve=resolve;});
    }
    if(session)return client;
    show("Sign in with the owner account.");
    return new Promise(resolve=>{pendingResolve=resolve;});
  }

  async function authFetch(url,options={}){
    if(!client)throw new root.AppAuth.AuthError("Sign in is required.","AUTH_REQUIRED",401);
    try{return await client.fetchWithAuth(url,options);}
    catch(error){
      if(error?.code==="AUTH_REQUIRED"){
        reloadAfterSignIn=true;
        show("Your sign-in has expired. Sign in again to continue.");
      }
      throw error;
    }
  }

  async function signOut(){
    try{if(client)await client.signOut();}
    catch(error){console.error("Sign-out could not be confirmed by the server:",error);}
    root.location.reload();
  }

  root.AppAuthGate={
    start,
    fetch:authFetch,
    signOut,
    userId:()=>{try{return client?.storedSession()?.user?.id||null;}catch{return null;}}
  };
})(globalThis);
