package com.moyuu.launchpad;
import java.io.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import javax.crypto.*;
import javax.crypto.spec.SecretKeySpec;

public final class StateCheckpointFixture {
    interface Action {void run() throws Exception;}
    static int checks;
    static void check(boolean condition){if(!condition)throw new AssertionError();checks++;}
    static void reject(Action action) throws Exception {try{action.run();}catch(Exception expected){checks++;return;}throw new AssertionError("Expected rejection");}
    static final class Memory implements StateRecords.Store {String raw="";boolean fail;int writes;public String read(){return raw;}public boolean write(String value){writes++;raw=value;return !fail;}}
    public static void main(String[] args) throws Exception {
        File directory=new File(args[0]);KeyGenerator generator=KeyGenerator.getInstance("AES");generator.init(256);SecretKey key=generator.generateKey(),wrong=generator.generateKey();List<Boolean> requests=new ArrayList<>();StateCipher.Keys keys=create->{requests.add(create);return key;};
        String state="{\"devices\":[{\"token\":\"private-fixture\"}],\"theme\":\"dark\"}",encrypted=StateCipher.encode(state,keys);
        check(!encrypted.contains("private-fixture"));check(StateCipher.decode(encrypted,keys).equals(state));check(requests.equals(Arrays.asList(true,false)));
        requests.clear();check(StateCipher.decode("",keys).equals("{}")&&requests.isEmpty());
        reject(()->StateCipher.decode(encrypted,create->{check(!create);throw new Exception("missing key");}));
        reject(()->StateCipher.decode(encrypted,create->wrong));reject(()->StateCipher.decode(encrypted+":extra",keys));reject(()->StateCipher.decode("AA==:AA==",keys));
        String[] parts=encrypted.split(":");byte[] changed=Base64.getDecoder().decode(parts[1]);changed[0]^=1;reject(()->StateCipher.decode(parts[0]+":"+Base64.getEncoder().encodeToString(changed),keys));
        reject(()->StateCipher.encode("x".repeat(StateCipher.LIMIT+1),keys));
        String legacyLarge="中".repeat(800000);check(StateCipher.decode(StateCipher.encode(legacyLarge,keys),keys).equals(legacyLarge));
        StateCheckpoint checkpoint=new StateCheckpoint(1000,"0.4.6-beta.1",13,"1.0.0",100,encrypted);checkpoint.save(directory);List<StateCheckpoint> saved=StateCheckpoint.list(directory);check(saved.size()==1&&saved.get(0).sourceBuild==13&&saved.get(0).targetBuild==100);check(StateCipher.decode(saved.get(0).encrypted,keys).equals(state));
        File original=Objects.requireNonNull(directory.listFiles())[0];byte[] bytes=Files.readAllBytes(original.toPath());check(!new String(bytes,StandardCharsets.UTF_8).contains("private-fixture"));
        File corrupt=new File(directory,"f".repeat(32)+".lps");byte[] tampered=bytes.clone();tampered[10]^=1;Files.write(corrupt.toPath(),tampered);reject(()->StateCheckpoint.read(corrupt));check(StateCheckpoint.list(directory).size()==1&&corrupt.exists());
        File truncated=new File(directory,"e".repeat(32)+".lps");Files.write(truncated.toPath(),Arrays.copyOf(bytes,bytes.length-8));reject(()->StateCheckpoint.read(truncated));
        new StateCheckpoint(2000,"1.0.0",100,"1.1.0",101,encrypted).save(directory);check(StateCheckpoint.list(directory).get(0).sourceBuild==100);check(Arrays.equals(bytes,Files.readAllBytes(original.toPath())));
        File link=new File(directory,"d".repeat(32)+".lps");Files.createSymbolicLink(link.toPath(),original.toPath());reject(()->StateCheckpoint.read(link));
        File linkedDirectory=new File(directory.getParentFile(),"linked");Files.createSymbolicLink(linkedDirectory.toPath(),directory.toPath());reject(()->checkpoint.save(linkedDirectory));check(StateCheckpoint.list(directory).size()==2);
        File recordsDir=new File(directory,"records");Memory memory=new Memory();StateRecords.Validate validate=value->{if(!value.startsWith("{")||!value.endsWith("}"))throw new Exception("Not a fixture object");};StateRecords records=new StateRecords(memory,keys,recordsDir,validate);
        check(records.read().equals("{}"));records.write(state);check(records.read().equals(state));records.checkpoint("0.4.6-beta.1",13,"1.0.0",100);String before=memory.raw;memory.raw="damaged-original";check(records.canRestore());int writes=memory.writes;reject(()->records.write("{}"));check(memory.writes==writes&&memory.raw.equals("damaged-original"));records.restore();check(memory.raw.equals(before)&&records.read().equals(state));check(StateCheckpoint.list(new File(recordsDir,"preserved")).get(0).encrypted.equals("damaged-original"));
        SecretKey[] available={key};StateCipher.Keys loss=create->{check(!create);if(available[0]==null)throw new Exception("Key unavailable");return available[0];};StateRecords missing=new StateRecords(memory,loss,recordsDir,validate);available[0]=null;String retained=memory.raw;reject(missing::read);reject(()->missing.write("{}"));check(memory.raw.equals(retained)&&!missing.canRestore());available[0]=key;check(missing.read().equals(state));
        memory.fail=true;reject(()->records.write("{}"));int failedWrites=memory.writes;reject(records::read);StateRecords reopened=new StateRecords(memory,keys,recordsDir,validate);reject(reopened::read);reject(()->reopened.write(state));check(memory.writes==failedWrites&&!reopened.canRestore());
        File blocked=new File(directory,"not-a-directory");Files.write(blocked.toPath(),new byte[]{1});Memory other=new Memory();other.raw=encrypted;StateRecords noSpace=new StateRecords(other,keys,blocked,validate);reject(()->noSpace.checkpoint("1.0.0",100,"1.1.0",101));check(other.raw.equals(encrypted)&&other.writes==0);
        File retention=new File(directory,"retention");for(int i=1;i<=7;i++)new StateCheckpoint(i,"1.0.0",i,"1.1.0",100,encrypted).save(retention);File bad=new File(retention,"c".repeat(32)+".lps");Files.write(bad.toPath(),new byte[]{1});StateCheckpoint.trim(retention,5);List<StateCheckpoint> retainedEntries=StateCheckpoint.list(retention);check(retainedEntries.size()==5&&retainedEntries.get(0).sourceBuild==7&&retainedEntries.get(4).sourceBuild==3);check(bad.exists());
        new StateCheckpoint(System.currentTimeMillis()+86400000,"future-clock",99,"1.1.0",100,encrypted).save(retention);StateRecords clockRollback=new StateRecords(other,keys,retention,validate);clockRollback.checkpoint("current",100,"1.1.0",101);check(StateCheckpoint.list(retention).size()==5&&StateCheckpoint.list(retention).get(0).sourceVersion.equals("current"));
        Memory failedRecovery=new Memory();failedRecovery.raw=encrypted;StateRecords restoreFailure=new StateRecords(failedRecovery,keys,new File(directory,"failed-recovery"),validate);restoreFailure.checkpoint("1.0.0",100,"1.1.0",101);restoreFailure.write("{\"new\":true}");String preservedOriginal=failedRecovery.raw;failedRecovery.fail=true;reject(restoreFailure::restore);reject(restoreFailure::read);check(StateCheckpoint.list(new File(directory,"failed-recovery/preserved")).get(0).encrypted.equals(preservedOriginal));
        System.out.println("{\"checks\":"+checks+"}");
    }
}
