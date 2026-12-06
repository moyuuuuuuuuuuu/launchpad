package com.moyuu.launchpad;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;

/** Private encrypted-state checkpoints. Never contains plaintext or an exported key. */
final class StateCheckpoint {
    final long createdAt,sourceBuild,targetBuild;
    final String sourceVersion,targetVersion,encrypted;
    private static final int MAX=8100000;
    StateCheckpoint(long createdAt,String sourceVersion,long sourceBuild,String targetVersion,long targetBuild,String encrypted){this.createdAt=createdAt;this.sourceVersion=sourceVersion;this.sourceBuild=sourceBuild;this.targetVersion=targetVersion;this.targetBuild=targetBuild;this.encrypted=encrypted;}
    private byte[] bytes() throws Exception {
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();try(DataOutputStream out=new DataOutputStream(bytes)){
            out.writeInt(0x4c505331);out.writeLong(createdAt);out.writeUTF(sourceVersion);out.writeLong(sourceBuild);out.writeUTF(targetVersion);out.writeLong(targetBuild);byte[] body=encrypted.getBytes(StandardCharsets.UTF_8);if(body.length>StateCipher.ENCRYPTED_LIMIT)throw new IOException("配置检查点过大");out.writeInt(body.length);out.write(body);
        }
        byte[] content=bytes.toByteArray();bytes.write(MessageDigest.getInstance("SHA-256").digest(content));return bytes.toByteArray();
    }
    void save(File directory) throws Exception {
        if(!directory.exists()&&!directory.mkdirs())throw new IOException("无法创建配置检查点目录");if(!directory.isDirectory()||Files.isSymbolicLink(directory.toPath()))throw new IOException("配置检查点目录无效");
        String name=UUID.randomUUID().toString().replace("-","")+".lps";File part=new File(directory,name+".pending"),target=new File(directory,name);boolean created=false;
        try{try(FileChannel channel=FileChannel.open(part.toPath(),StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE)){created=true;ByteBuffer bytes=ByteBuffer.wrap(bytes());while(bytes.hasRemaining())channel.write(bytes);channel.force(true);}read(part);Files.createLink(target.toPath(),part.toPath());}
        finally{if(created)Files.deleteIfExists(part.toPath());}
    }
    static StateCheckpoint read(File file) throws Exception {
        if(!file.isFile()||Files.isSymbolicLink(file.toPath())||file.length()<64||file.length()>MAX)throw new IOException("配置检查点不可用");byte[] bytes=Files.readAllBytes(file.toPath()),content=Arrays.copyOf(bytes,bytes.length-32),digest=Arrays.copyOfRange(bytes,bytes.length-32,bytes.length);
        if(!MessageDigest.isEqual(digest,MessageDigest.getInstance("SHA-256").digest(content)))throw new IOException("配置检查点校验失败");
        try(DataInputStream in=new DataInputStream(new ByteArrayInputStream(content))){if(in.readInt()!=0x4c505331)throw new IOException("配置检查点版本不兼容");long created=in.readLong();String source=in.readUTF();long sourceBuild=in.readLong();String target=in.readUTF();long targetBuild=in.readLong();int size=in.readInt();if(created<1||sourceBuild<0||targetBuild<0||source.length()>128||target.length()>128||size<0||size>StateCipher.ENCRYPTED_LIMIT||size!=in.available())throw new IOException("配置检查点内容无效");byte[] body=new byte[size];in.readFully(body);return new StateCheckpoint(created,source,sourceBuild,target,targetBuild,new String(body,StandardCharsets.UTF_8));}
    }
    static List<StateCheckpoint> list(File directory) throws Exception {
        if(!directory.exists())return Collections.emptyList();if(Files.isSymbolicLink(directory.toPath())||!directory.isDirectory())throw new IOException("配置检查点目录无效");File[] files=directory.listFiles((dir,name)->name.matches("[a-f0-9]{32}\\.lps"));if(files==null)throw new IOException("无法读取配置检查点");List<StateCheckpoint> values=new ArrayList<>();for(File file:files)try{values.add(read(file));}catch(Exception ignored){}values.sort((a,b)->Long.compare(b.createdAt,a.createdAt));return values;
    }
    static void trim(File directory,int keep) throws Exception {
        File[] files=directory.listFiles((dir,name)->name.matches("[a-f0-9]{32}\\.lps"));if(files==null)throw new IOException("无法整理配置检查点");
        Map<File,Long> valid=new HashMap<>();for(File file:files)try{valid.put(file,read(file).createdAt);}catch(Exception ignored){}
        List<File> ordered=new ArrayList<>(valid.keySet());ordered.sort((a,b)->Long.compare(valid.get(b),valid.get(a)));for(int i=keep;i<ordered.size();i++)Files.delete(ordered.get(i).toPath());
    }
}
