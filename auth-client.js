// Supabase email + password sign-in for a single-owner app.
// Adapted from job-tracker/auth-client.js (same behaviour, tested there and in tests/auth-client.test.mjs).
// Sign-up is deliberately not implemented: the owner account is created in the Supabase dashboard
// and "Allow new users to sign up" must be OFF.
(function(root){

  class AuthError extends Error{
    constructor(message,code="AUTH_ERROR",status=null){
      super(message);
      this.name="AuthError";
      this.code=code;
      this.status=status;
    }
  }

  // Legacy Supabase keys are JWTs; only the "anon" role may be used in a browser.
  // Returns "anon" for non-JWT keys (sb_publishable_…), the role claim for JWTs, or null if unreadable.
  function jwtRole(key){
    const parts=key.split(".");
    if(parts.length!==3)return "anon";
    try{
      const payload=parts[1].replace(/-/g,"+").replace(/_/g,"/");
      const claims=JSON.parse(root.atob(payload.padEnd(Math.ceil(payload.length/4)*4,"=")));
      return typeof claims?.role==="string"?claims.role:null;
    }catch{return null;}
  }

  class AuthClient{
    constructor({storage,persistentStorage=null,lockManager=root.navigator?.locks,fetchImpl=root.fetch.bind(root),now=()=>Date.now(),sessionKey="app-auth-v1",lockName=null}){
      this.sessionKey=sessionKey;
      this.lockName=lockName||`${sessionKey}-refresh`;
      this.storage=storage;
      this.persistentStorage=persistentStorage;
      this.lockManager=lockManager;
      this.fetchImpl=fetchImpl;
      this.now=now;
      this.baseUrl="";
      this.anonKey="";
      this.refreshPromise=null;
      this.rememberSession=false;
    }

    configure(baseUrl,anonKey){
      let url;
      try{url=new URL(baseUrl);}catch{throw new AuthError("The Supabase URL is invalid.","CONFIG_ERROR");}
      if(url.protocol!=="https:"||!url.hostname.endsWith(".supabase.co")||url.username||url.password||url.pathname!=="/"||url.search||url.hash){
        throw new AuthError("The app requires a valid HTTPS Supabase project URL.","CONFIG_ERROR");
      }
      if(typeof anonKey!=="string"||!anonKey||anonKey.startsWith("sb_secret_")||jwtRole(anonKey)!=="anon"){
        throw new AuthError("The app requires a public Supabase key; privileged keys are not accepted.","CONFIG_ERROR");
      }
      this.baseUrl=url.origin;
      this.anonKey=anonKey;
    }

    supportsPersistentSession(){
      return Boolean(this.persistentStorage&&this.lockManager?.request);
    }

    clearSession(){
      this.storage.removeItem(this.sessionKey);
      this.persistentStorage?.removeItem(this.sessionKey);
      this.rememberSession=false;
    }

    storedSession(){
      const persistentRaw=this.persistentStorage?.getItem(this.sessionKey)??null;
      const isPersistent=persistentRaw!==null;
      const raw=isPersistent?persistentRaw:this.storage.getItem(this.sessionKey);
      this.rememberSession=isPersistent;
      if(raw===null)return null;
      let value;
      try{value=JSON.parse(raw);}catch{
        this.clearSession();
        throw new AuthError("The saved sign-in session is invalid. Please sign in again.","SESSION_INVALID");
      }
      if(!value||typeof value.access_token!=="string"||typeof value.refresh_token!=="string"||
         typeof value.expires_at!=="number"||!value.user||typeof value.user.id!=="string"){
        this.clearSession();
        throw new AuthError("The saved sign-in session is incomplete. Please sign in again.","SESSION_INVALID");
      }
      return value;
    }

    saveSession(value,remember=this.rememberSession){
      const expiresIn=Number(value?.expires_in);
      if(!value||typeof value.access_token!=="string"||typeof value.refresh_token!=="string"||
         !Number.isFinite(expiresIn)||expiresIn<=0||!value.user||typeof value.user.id!=="string"){
        throw new AuthError("Authentication returned an invalid session.","SESSION_INVALID");
      }
      if(remember&&!this.supportsPersistentSession()){
        throw new AuthError("This browser cannot safely keep you signed in across tabs.","PERSISTENCE_UNAVAILABLE");
      }
      const session={
        access_token:value.access_token,
        refresh_token:value.refresh_token,
        expires_at:typeof value.expires_at==="number"?value.expires_at*1000:this.now()+expiresIn*1000,
        user:{id:value.user.id}
      };
      const destination=remember?this.persistentStorage:this.storage;
      destination.setItem(this.sessionKey,JSON.stringify(session));
      if(remember)this.storage.removeItem(this.sessionKey);
      else this.persistentStorage?.removeItem(this.sessionKey);
      this.rememberSession=remember;
      return session;
    }

    async authRequest(path,body,accessToken){
      const headers={apikey:this.anonKey,"Content-Type":"application/json"};
      if(accessToken)headers.Authorization=`Bearer ${accessToken}`;
      const response=await this.fetchImpl(`${this.baseUrl}/auth/v1/${path}`,{
        method:"POST",
        headers,
        body:JSON.stringify(body),
        credentials:"omit",
        cache:"no-store"
      });
      if(!response.ok){
        const code=response.status===400||response.status===401?"AUTH_REJECTED":"AUTH_SERVICE_ERROR";
        throw new AuthError(
          code==="AUTH_REJECTED"?"Sign-in was not accepted. Check your details or contact the account owner.":`Authentication service error (${response.status}).`,
          code,
          response.status
        );
      }
      return response.json();
    }

    async signInWithPassword(email,password,{remember=false}={}){
      if(typeof email!=="string"||!email.trim()||typeof password!=="string"||!password){
        throw new AuthError("Enter your account email and password.","INPUT_INVALID");
      }
      if(remember&&!this.supportsPersistentSession()){
        throw new AuthError("This browser cannot safely keep you signed in across tabs.","PERSISTENCE_UNAVAILABLE");
      }
      const session=await this.authRequest("token?grant_type=password",{email:email.trim(),password});
      return this.saveSession(session,remember);
    }

    refreshSession(rejectedAccessToken=null){
      if(this.refreshPromise)return this.refreshPromise;
      const refresh=async()=>{
        const current=this.storedSession();
        if(!current)return null;
        if(rejectedAccessToken&&current.access_token!==rejectedAccessToken)return current;
        if(!rejectedAccessToken&&current.expires_at>this.now()+60000)return current;
        try{
          const session=await this.authRequest("token?grant_type=refresh_token",{refresh_token:current.refresh_token});
          return this.saveSession(session,this.rememberSession);
        }catch(error){
          if(error.status===400||error.status===401)this.clearSession();
          throw error;
        }
      };
      const hasPersistentSession=this.rememberSession||
        Boolean(this.persistentStorage&&this.persistentStorage.getItem(this.sessionKey)!==null);
      if(hasPersistentSession&&!this.supportsPersistentSession()){
        return Promise.reject(new AuthError("This browser cannot safely refresh a remembered sign-in.","PERSISTENCE_UNAVAILABLE"));
      }
      const operation=hasPersistentSession
        ?this.lockManager.request(this.lockName,refresh)
        :refresh();
      this.refreshPromise=Promise.resolve(operation).finally(()=>{this.refreshPromise=null;});
      return this.refreshPromise;
    }

    async restoreSession(){
      const session=this.storedSession();
      if(!session)return null;
      if(session.expires_at>this.now()+60000)return session;
      try{return await this.refreshSession();}
      catch(error){
        if(error.status===400||error.status===401)return null;
        throw new AuthError("The saved sign-in could not be verified. Connect to refresh your session.","AUTH_UNAVAILABLE",error.status??null);
      }
    }

    async fetchWithAuth(url,options={}){
      const session=await this.restoreSession();
      if(!session)throw new AuthError("Sign in is required.","AUTH_REQUIRED",401);
      const send=current=>{
        const headers=new Headers(options.headers||{});
        headers.set("apikey",this.anonKey);
        headers.set("Authorization",`Bearer ${current.access_token}`);
        return this.fetchImpl(url,{...options,headers,credentials:"omit"});
      };
      const response=await send(session);
      if(response.status!==401)return response;
      let refreshed;
      try{refreshed=await this.refreshSession(session.access_token);}
      catch(error){
        if(error.status===400||error.status===401)throw new AuthError("Your sign-in has expired. Please sign in again.","AUTH_REQUIRED",401);
        throw new AuthError("Your sign-in could not be refreshed. Connect to try again.","AUTH_UNAVAILABLE",error.status??null);
      }
      if(!refreshed)throw new AuthError("Your sign-in has expired. Please sign in again.","AUTH_REQUIRED",401);
      const retry=await send(refreshed);
      if(retry.status===401){
        this.clearSession();
        throw new AuthError("Your sign-in has expired. Please sign in again.","AUTH_REQUIRED",401);
      }
      return retry;
    }

    async signOut(){
      let session;
      try{session=this.storedSession();}
      finally{this.clearSession();}
      if(session){
          const response=await this.fetchImpl(`${this.baseUrl}/auth/v1/logout`,{
            method:"POST",
            headers:{apikey:this.anonKey,Authorization:`Bearer ${session.access_token}`},
            credentials:"omit",
            cache:"no-store"
          });
          if(!response.ok&&response.status!==401)throw new AuthError(`Sign-out could not be confirmed (${response.status}).`,"SIGN_OUT_FAILED",response.status);
      }
    }
  }

  root.AppAuth={AuthClient,AuthError};
})(globalThis);
