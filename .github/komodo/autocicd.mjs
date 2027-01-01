import {createCipheriv,createHash,publicEncrypt,randomBytes} from 'node:crypto'
import {readFileSync} from 'node:fs'
const origin='https://autocicd.moyuu.ink'
let cached
async function identity(){
  if(cached && Date.now()<cached.until) return cached.token
  const url=new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL)
  if(url.protocol!=='https:' || !url.hostname.endsWith('.actions.githubusercontent.com')) throw Error('Unexpected GitHub identity endpoint')
  url.searchParams.set('audience',origin)
  const result=await fetch(url,{headers:{authorization:'Bearer '+process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN},redirect:'error',signal:AbortSignal.timeout(15000)})
  if(!result.ok) throw Error('GitHub OIDC unavailable')
  const {value}=await result.json()
  if(!value) throw Error('GitHub OIDC missing token')
  cached={token:value,until:Date.now()+120000}
  return value
}
export function envelope(pub,token,body,key,secret){
  if(!key||!secret)throw Error('Missing project credentials')
  const binding=createHash('sha256').update(token+'\n'+body).digest('hex')
  return publicEncrypt({key:pub,oaepHash:'sha256'},Buffer.from(JSON.stringify([key,secret,binding]))).toString('base64')
}
export async function sendNotification(op,data){
  const token=await identity(),body=JSON.stringify({op,data})
  const box=envelope(readFileSync(new URL('./autocicd.pub',import.meta.url)),token,body,process.env.KOMODO_API_KEY,process.env.KOMODO_API_SECRET)
  const extra={}
  if(op!=='component/status'){
    const key=randomBytes(32),iv=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',key,iv)
    cipher.setAAD(Buffer.from(token+'\n'+body))
    const encrypted=Buffer.concat([cipher.update(process.env.NAS_JOB_TOKEN,'utf8'),cipher.final()])
    const wrapped=publicEncrypt({key:readFileSync(new URL('./autocicd.pub',import.meta.url)),oaepHash:'sha256'},key)
    extra['X-Registry-Envelope']=Buffer.concat([wrapped,iv,cipher.getAuthTag(),encrypted]).toString('base64')
  }
  const res=await fetch('https://autocicd-relay.janmas-cromwell.workers.dev/v1/notify',{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(95000),
    headers:{...extra,'content-type':'application/json',authorization:'Bearer '+token,'X-Project-Envelope':box,'User-Agent':'Moyuu-Release/2.0'}})
  return res
}
