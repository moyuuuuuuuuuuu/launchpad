package com.moyuu.launchpad;

import android.content.SharedPreferences;
import java.io.File;
import org.json.JSONObject;

/** Android adapter; ordinary state recovery cannot roll back licensing or release floors. */
final class LocalStateStore {
    private final StateRecords records;
    private boolean recoveryPending;
    LocalStateStore(SharedPreferences preferences,StateCipher.Keys keys,File directory){records=new StateRecords(new StateRecords.Store(){
        public Object identity(){return preferences;}
        public String read() throws Exception {Object value=preferences.getAll().get("encryptedState");if(value==null)return "";if(!(value instanceof String))throw new Exception("配置存储类型无效");return (String)value;}
        public boolean write(String value){return preferences.edit().putString("encryptedState",value).commit();}
    },keys,directory,value->{JSONObject parsed=new JSONObject(value);if(parsed.has("configurationSchema")){Object schema=parsed.get("configurationSchema");if(!(schema instanceof Number)||((Number)schema).doubleValue()!=1)throw new Exception("本机配置格式需要兼容版本，原数据已保留");}});}
    String read() throws Exception{return records.read();}
    synchronized void write(String json) throws Exception{if(recoveryPending)throw new Exception("正在恢复配置，暂不保存旧页面");records.write(json);}
    void checkpoint(String source,long sourceBuild,String target,long targetBuild) throws Exception{records.checkpoint(source,sourceBuild,target,targetBuild);}
    synchronized void restore() throws Exception{recoveryPending=true;try{records.restore();}catch(Exception error){recoveryPending=false;throw error;}}
    JSONObject status(){JSONObject value=new JSONObject();try{try{value.put("schema",1).put("ready",true).put("state",read());}catch(Exception error){value.put("schema",1).put("ready",false);}value.put("canRestore",records.canRestore());}catch(Exception ignored){}return value;}
}
