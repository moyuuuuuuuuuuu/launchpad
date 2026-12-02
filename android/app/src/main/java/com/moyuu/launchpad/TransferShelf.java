package com.moyuu.launchpad;

import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/** Private, disk-backed file shelf. Incomplete files are disposable transfer cache. */
final class TransferShelf {
    private final File root;
    private static final long LIMIT=8L*1024*1024*1024;
    private static final int CHUNK=512*1024;
    TransferShelf(File files) throws Exception {root=new File(files,"transfer-shelf");if(!root.isDirectory()&&!root.mkdirs())throw new IOException("无法创建暂存目录");purgeIncomplete();}
    private File file(String id,String suffix) throws Exception {if(id==null||!id.matches("[a-f0-9]{24}"))throw new IOException("文件编号无效");return new File(root,id+suffix);}
    private JSONObject metadata(String id) throws Exception {try(InputStream in=new FileInputStream(file(id,".json"))){ByteArrayOutputStream bytes=new ByteArrayOutputStream();byte[] buffer=new byte[4096];int n;while((n=in.read(buffer))!=-1){bytes.write(buffer,0,n);if(bytes.size()>16384)throw new IOException("暂存记录无效");}return new JSONObject(bytes.toString("UTF-8"));}}
    private void save(JSONObject f) throws Exception {File temp=file(f.getString("id"),".tmp"),dest=file(f.getString("id"),".json");try(FileOutputStream out=new FileOutputStream(temp)){out.write(f.toString().getBytes(StandardCharsets.UTF_8));out.getFD().sync();}if(!temp.renameTo(dest))throw new IOException("无法保存暂存记录");}
    synchronized void purgeIncomplete(){File[] files=root.listFiles();if(files==null)return;for(File f:files){String name=f.getName();if(name.matches("[a-f0-9]{24}\\.(json|bin|tmp)")){String id=name.substring(0,24);try{if(!metadata(id).optBoolean("complete"))remove(id);}catch(Exception e){try{remove(id);}catch(Exception ignored){}}}}}
    private void remove(String id)throws Exception{for(String suffix:new String[]{".bin",".json",".tmp"}){File f=file(id,suffix);if(f.exists()&&!f.delete())throw new IOException("无法清理未完成分片");}}
    synchronized File exportFile(String id)throws Exception{JSONObject f=metadata(id);if(!f.optBoolean("complete"))throw new IOException("文件尚未校验完成");return file(id,".bin");}
    synchronized String name(String id)throws Exception{return metadata(id).getString("name");}
    synchronized String execute(String op,JSONObject x)throws Exception{
        if(op.equals("list")){JSONArray list=new JSONArray();File[] files=root.listFiles();if(files!=null)for(File f:files)if(f.getName().endsWith(".json")){JSONObject m=metadata(f.getName().substring(0,24));if(m.optBoolean("complete"))list.put(m);}return new JSONObject().put("files",list).toString();}
        if(op.equals("purge")){purgeIncomplete();return "{\"ok\":true}";}
        String id=x.optString("id");
        if(op.equals("begin")){
            if(id.isEmpty())id=java.util.UUID.randomUUID().toString().replace("-", "").substring(0,24);
            String name=x.getString("name");long size=x.getLong("size");if(size<0||size>LIMIT||name.length()>240||name.contains("/")||name.contains("\\"))throw new IOException("文件信息无效，单文件支持至 8 GB");
            if(file(id,".json").exists()){JSONObject old=metadata(id);if(old.getLong("size")!=size||!old.getString("name").equals(name)||!old.optString("sha256").equals(x.optString("sha256")))throw new IOException("暂存任务不一致");return old.toString();}
            long reserved=0;File[] pending=root.listFiles();if(pending!=null)for(File candidate:pending)if(candidate.getName().endsWith(".json")){JSONObject record=metadata(candidate.getName().substring(0,24));if(!record.optBoolean("complete"))reserved+=Math.max(0,record.getLong("size")-record.getLong("offset"));}
            if(root.getUsableSpace()<size+reserved+64L*1024*1024)throw new IOException("平板可用存储空间不足");
            JSONObject f=new JSONObject().put("id",id).put("name",name).put("size",size).put("offset",0).put("sha256",x.optString("sha256")).put("complete",false).put("at",System.currentTimeMillis());
            try(FileOutputStream out=new FileOutputStream(file(id,".bin"))){out.getFD().sync();}save(f);return f.toString();
        }
        JSONObject f=metadata(id);File data=file(id,".bin");
        if(op.equals("append")){
            String encoded=x.getString("data");if(encoded.length()>699052)throw new IOException("分片过大");byte[] bytes=Base64.decode(encoded,Base64.NO_WRAP);long offset=x.getLong("offset");
            if(f.optBoolean("complete")||bytes.length==0||bytes.length>CHUNK||offset!=f.getLong("offset")||offset+bytes.length>f.getLong("size"))throw new IOException("暂存分片顺序无效");
            try(RandomAccessFile out=new RandomAccessFile(data,"rw")){out.seek(offset);out.write(bytes);out.setLength(offset+bytes.length);}
            f.put("offset",offset+bytes.length);save(f);return new JSONObject().put("offset",offset+bytes.length).toString();
        }
        if(op.equals("chunk")){long offset=x.getLong("offset"),size=f.getLong("offset");if(offset<0||offset>=size)throw new IOException("读取位置无效");byte[] bytes=new byte[(int)Math.min(Math.min(CHUNK,Math.max(1,x.optInt("limit",CHUNK))),size-offset)];try(RandomAccessFile in=new RandomAccessFile(data,"r")){in.seek(offset);in.readFully(bytes);}return new JSONObject().put("data",Base64.encodeToString(bytes,Base64.NO_WRAP)).put("offset",offset+bytes.length).toString();}
        if(op.equals("finish")){
            if(f.getLong("offset")!=f.getLong("size")||data.length()!=f.getLong("size"))throw new IOException("文件尚未传完");
            MessageDigest hash=MessageDigest.getInstance("SHA-256");try(InputStream in=new FileInputStream(data)){byte[] bytes=new byte[CHUNK];int n;while((n=in.read(bytes))!=-1)hash.update(bytes,0,n);}
            StringBuilder value=new StringBuilder();for(byte b:hash.digest())value.append(String.format("%02x",b));String digest=value.toString();if(!digest.equals(x.getString("sha256"))||(!f.optString("sha256").isEmpty()&&!digest.equals(f.getString("sha256"))))throw new IOException("暂存文件校验失败");
            f.put("sha256",digest).put("complete",true);save(f);return f.toString();
        }
        if(op.equals("remove")){remove(id);return "{\"ok\":true}";}
        throw new IOException("不支持的暂存操作");
    }
}
