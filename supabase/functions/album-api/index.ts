import { createClient } from "npm:@supabase/supabase-js@2.49.4";
const url=Deno.env.get("SUPABASE_URL")!;
const secret=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}").default;
const db=createClient(url,secret,{auth:{persistSession:false,autoRefreshToken:false}});
const bucket=db.storage.from("wedding-album");
const origin="https://beatriz-gabriela.github.io";
const headers={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Methods":"GET,POST,DELETE,OPTIONS","Access-Control-Allow-Headers":"content-type,x-album-token","Cache-Control":"no-store","Content-Type":"application/json; charset=utf-8","Vary":"Origin"};
const respond=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
const fail=(message:string,status=400)=>respond({error:message},status);
async function hash(token:string){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))),x=>x.toString(16).padStart(2,"0")).join("");}
function token(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join("");}
function requireOk<T>(result:{data:T,error:any}):T{if(result.error)throw new Error(result.error.message);return result.data;}
async function session(g:any){
 const s=requireOk(await db.from("album_settings").select("*").eq("id",true).single());
 const now=Date.now(), opens=Date.parse(s.opens_at), closes=Date.parse(s.closes_at);
 const {count:p,error:pe}=await db.from("album_media").select("id",{count:"exact",head:true}).eq("guest_id",g.id).eq("kind","photo");
 const {count:v,error:ve}=await db.from("album_media").select("id",{count:"exact",head:true}).eq("guest_id",g.id).eq("kind","video");
 if(pe||ve)throw new Error("contagem");
 return {name:g.name,admin:g.role==="admin",viewer:g.role==="viewer",test:g.test_mode,open:g.role!=="viewer"&&(g.test_mode||(now>=opens&&now<closes)),opens_at:s.opens_at,closes_at:s.closes_at,server_time:new Date(now).toISOString(),photo_limit:s.photo_limit,video_limit:s.video_limit,photo_used:p||0,video_used:v||0,photo_bytes:s.max_photo_bytes,video_bytes:s.max_video_bytes};
}
function sniff(b:Uint8Array){if(b[0]===255&&b[1]===216&&b[2]===255)return "image/jpeg";if(b[0]===0x1a&&b[1]===0x45&&b[2]===0xdf&&b[3]===0xa3)return "video/webm";if(b.length>12&&String.fromCharCode(...b.slice(4,8))==="ftyp")return "video/mp4";return "";}
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 try{
  const u=new URL(req.url), action=u.searchParams.get("action")||"session";
  const t=req.headers.get("x-album-token")||"";
  const publicView=!t;
  let g:any;
  if(publicView){
   // The website gallery is read-only. Never let anonymous requests reach mutation handlers.
   if(req.method!=="GET"||!["session","gallery","asset"].includes(action))return fail("Use o QR Code individual para enviar registros.",403);
   if(action==="session")return respond({name:"",public:true,viewer:true,admin:false,test:false,open:false,photo_limit:0,video_limit:0,photo_used:0,video_used:0});
   g={id:null,role:"public",test_mode:false};
  }else{
   if(!/^[0-9a-f]{64}$/.test(t))return fail("Use o QR Code individual da sua plaquinha.",401);
   const {data:guest,error:ge}=await db.from("album_guests").select("id,name,role,active,test_mode").eq("token_hash",await hash(t)).eq("active",true).maybeSingle();
   if(ge||!guest)return fail("QR Code inválido ou desativado.",401);
   g=guest;
   if(g.role==="guest"){
    const settings=requireOk(await db.from("album_settings").select("closes_at").eq("id",true).single());
    if(Date.now()>=Date.parse(settings.closes_at))return fail("O acesso pelo QR Code foi encerrado. A galeria continua disponível pelo site.",410);
   }
  }
  if(action==="session"&&req.method==="GET")return respond(await session(g));
  if(action==="gallery"&&req.method==="GET"){
   const offset=Math.max(0,Math.min(20000,Number(u.searchParams.get("offset"))||0));
   let query=db.from("album_media").select("id,guest_id,kind,storage_path,thumbnail_path,created_at,album_guests!inner(name,test_mode)").eq("state","published");
   if(!g.test_mode&&g.role!=="admin")query=query.eq("album_guests.test_mode",false);
   const rows=requireOk(await query.order("created_at",{ascending:false}).order("id",{ascending:false}).range(offset,offset+23));
   const items=await Promise.all(rows.map(async(r:any)=>{const {data}=await bucket.createSignedUrl(r.thumbnail_path||r.storage_path,900);return {id:r.id,kind:r.kind,created_at:r.created_at,name:publicView?null:r.album_guests?.name||"Convidado",own:!publicView&&r.guest_id===g.id,can_delete:!publicView&&(r.guest_id===g.id||g.role==="admin"),url:data?.signedUrl||null};}));
   return respond({items,next:rows.length===24?offset+24:null});
  }
  if(action==="asset"&&req.method==="GET"){
   const id=u.searchParams.get("id")||"";if(!/^[0-9a-f-]{36}$/i.test(id))return fail("ID inválido.");
   const {data:m,error:me}=await db.from("album_media").select("id,kind,storage_path,created_at,album_guests(test_mode)").eq("id",id).eq("state","published").maybeSingle();
   if(me||!m||((m.album_guests as any)?.test_mode&&!g.test_mode&&g.role!=="admin"))return fail("Registro não encontrado.",404);
   const ext=m.storage_path.split(".").pop()||"jpg";const filename="BB-"+m.kind+"-"+m.id.slice(0,8)+"."+ext;
   const data=requireOk(await bucket.createSignedUrl(m.storage_path,900));
   const download=requireOk(await bucket.createSignedUrl(m.storage_path,900,{download:filename}));
   return respond({url:data.signedUrl,downloadUrl:download.signedUrl,filename,mime:ext==="jpg"?"image/jpeg":ext==="mp4"?"video/mp4":"video/webm"});
  }
  if(action==="upload"&&req.method==="POST"){
   const s=await session(g);if(!s.open)return fail("Envios disponíveis somente durante a festa.",403);
   const size=Number(req.headers.get("content-length")||0);if(size>4600000)return fail("Arquivo muito grande.",413);
   const kind=u.searchParams.get("kind");if(kind!=="photo"&&kind!=="video")return fail("Tipo inválido.");
   let bytes:Uint8Array,thumb:Uint8Array|null=null;
   if(kind==="photo"&&(req.headers.get("content-type")||"").startsWith("multipart/form-data")){
    const data=await req.formData();const original=data.get("original"),thumbnail=data.get("thumbnail");
    if(!(original instanceof File)||!(thumbnail instanceof File)||thumbnail.size>50000)return fail("Imagem inválida.");
    bytes=new Uint8Array(await original.arrayBuffer());thumb=new Uint8Array(await thumbnail.arrayBuffer());
    if(sniff(thumb)!=="image/jpeg")return fail("Prévia inválida.");
   }else{bytes=new Uint8Array(await req.arrayBuffer());}
   const mime=sniff(bytes),totalBytes=bytes.byteLength+(thumb?.byteLength||0);
   if((kind==="photo"&&mime!=="image/jpeg")||(kind==="video"&&!["video/mp4","video/webm"].includes(mime)))return fail("Formato não permitido.");
   if(totalBytes>(kind==="photo"?s.photo_bytes:s.video_bytes))return fail("Arquivo muito grande; tente novamente.",413);
   const path=g.id+"/"+crypto.randomUUID()+"."+(mime==="image/jpeg"?"jpg":mime==="video/mp4"?"mp4":"webm");
   const {data:id,error:re}=await db.rpc("album_reserve",{p_guest:g.id,p_kind:kind,p_path:path,p_bytes:totalBytes});
   if(re){const m=re.message; return fail(m.includes("QUOTA")?"Seu limite foi atingido.":m.includes("CLOSED")?"Período de envio encerrado.":m.includes("STORAGE_LIMIT")?"Álbum atingiu a capacidade de armazenamento.":"Não foi possível reservar o envio.",409);}
   const {error:up}=await bucket.upload(path,bytes,{contentType:mime,upsert:false});
   if(up){await db.from("album_media").delete().eq("id",id);return fail("Falha de envio. Tente novamente.",500);}
   const thumbnail_path=thumb?path+".thumb.jpg":null;
   if(thumb&&thumbnail_path){const {error:tu}=await bucket.upload(thumbnail_path,thumb,{contentType:"image/jpeg",upsert:false,cacheControl:"3600"});if(tu){await bucket.remove([path]);await db.from("album_media").delete().eq("id",id);return fail("Falha ao salvar a prévia. Tente novamente.",500);}}
   const {error:pub}=await db.from("album_media").update({state:"published",thumbnail_path}).eq("id",id);
   if(pub){await bucket.remove(thumbnail_path?[path,thumbnail_path]:[path]);await db.from("album_media").delete().eq("id",id);return fail("Falha ao publicar. Tente novamente.",500);}
   return respond(await session(g));
  }
  if(action==="delete"&&req.method==="DELETE"){
   const id=u.searchParams.get("id")||"";if(!/^[0-9a-f-]{36}$/i.test(id))return fail("ID inválido.");
   const {data:m}=await db.from("album_media").select("id,guest_id,storage_path,thumbnail_path").eq("id",id).maybeSingle();
   if(!m||(m.guest_id!==g.id&&g.role!=="admin"))return fail("Sem permissão.",403);
   const {error}=await bucket.remove(m.thumbnail_path?[m.storage_path,m.thumbnail_path]:[m.storage_path]);if(error)return fail("Não foi possível excluir.",500);
   requireOk(await db.from("album_media").delete().eq("id",id));return respond(await session(g));
  }
  if(g.role!=="admin")return fail("Sem permissão.",403);
  if(action==="guests"&&req.method==="GET"){
   const rows=requireOk(await db.from("album_guests").select("id,name,active,role,test_mode,album_media(kind,state)").order("name"));
   return respond({guests:rows.map((r:any)=>({id:r.id,name:r.name,active:r.active,role:r.role,test:r.test_mode,photos:r.album_media.filter((m:any)=>m.kind==="photo"&&m.state==="published").length,videos:r.album_media.filter((m:any)=>m.kind==="video"&&m.state==="published").length}))});
  }
  if(action==="invite"&&req.method==="POST"){
   const body=await req.json();const names=body.names;
   if(!Array.isArray(names)||names.length>250||!names.length||names.some((n:any)=>typeof n!=="string"||!n.trim()||n.trim().length>100))return fail("Informe de 1 a 250 nomes válidos.");
   const invites=await Promise.all(names.map(async(n:string)=>{const raw=token();return {name:n.trim(),raw,hash:await hash(raw)};}));
   requireOk(await db.from("album_guests").insert(invites.map(i=>({name:i.name,token_hash:i.hash}))));
   return respond({invites:invites.map(i=>({name:i.name,token:i.raw}))});
  }
  if(action==="revoke"&&req.method==="POST"){
   const body=await req.json();if(typeof body.id!=="string"||body.id===g.id)return fail("ID inválido.");
   requireOk(await db.from("album_guests").update({active:false}).eq("id",body.id).eq("role","guest"));return respond({ok:true});
  }
  return fail("Operação não encontrada.",404);
 }catch(e){console.error("album request failed",String(e instanceof Error?e.message:"unknown").slice(0,250));return fail("Não foi possível concluir a operação. Tente novamente.",500);}
});