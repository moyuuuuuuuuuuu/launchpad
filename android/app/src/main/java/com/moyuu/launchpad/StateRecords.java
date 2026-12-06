package com.moyuu.launchpad;

import java.io.File;
import java.util.*;

/** Persistence protocol independent of Android so failed commits/recovery can be exercised. */
final class StateRecords {
    interface Store {String read() throws Exception;boolean write(String value) throws Exception;default Object identity(){return this;}}
    interface Validate {void check(String value) throws Exception;}
    private static final Object LOCK=new Object();
    private static final Map<Object,Boolean> UNCONFIRMED=new WeakHashMap<>();
    private final Store store;private final StateCipher.Keys keys;private final File directory;private final Validate validate;
    StateRecords(Store store,StateCipher.Keys keys,File directory,Validate validate){this.store=store;this.keys=keys;this.directory=directory;this.validate=validate;}
    private String decode(String raw) throws Exception {String value=StateCipher.decode(raw,keys);validate.check(value);return value;}
    private void healthy() throws Exception {if(UNCONFIRMED.containsKey(store.identity()))throw new Exception("配置写入尚未确认，请重新启动应用核查存储");}
    String read() throws Exception {synchronized(LOCK){healthy();return decode(store.read());}}
    private void commit(String encrypted) throws Exception {try{if(!store.write(encrypted)||!encrypted.equals(store.read()))throw new Exception("配置未确认保存");decode(store.read());}catch(Exception error){UNCONFIRMED.put(store.identity(),true);throw error;}}
    void write(String json) throws Exception {synchronized(LOCK){read();validate.check(json);commit(StateCipher.encode(json,keys));}}
    void checkpoint(String source,long sourceBuild,String target,long targetBuild) throws Exception {synchronized(LOCK){read();long at=System.currentTimeMillis();for(StateCheckpoint previous:StateCheckpoint.list(directory))at=Math.max(at,Math.addExact(previous.createdAt,1));new StateCheckpoint(at,source,sourceBuild,target,targetBuild,store.read()).save(directory);StateCheckpoint.trim(directory,5);}}
    private StateCheckpoint recovery() throws Exception {for(StateCheckpoint value:StateCheckpoint.list(directory))try{decode(value.encrypted);return value;}catch(Exception ignored){}throw new Exception("没有可读取的加密配置检查点");}
    boolean canRestore(){synchronized(LOCK){try{healthy();recovery();return true;}catch(Exception ignored){return false;}}}
    void restore() throws Exception {synchronized(LOCK){healthy();StateCheckpoint backup=recovery();String original=store.read();if(original.length()>StateCipher.ENCRYPTED_LIMIT)throw new Exception("原配置过大，已保留");
        new StateCheckpoint(System.currentTimeMillis(),"before-recovery",0,"recovery",0,original).save(new File(directory,"preserved"));commit(backup.encrypted);
    }}
}
