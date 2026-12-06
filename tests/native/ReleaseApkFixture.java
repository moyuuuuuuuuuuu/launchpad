package com.moyuu.launchpad;
import java.io.*;
import java.nio.file.*;
import java.security.*;
import java.util.*;
public final class ReleaseApkFixture {
    public static void main(String[] args) throws Exception {
        String expected=args[0];File valid=new File(args[1]),changed=new File(args[2]),other=new File(args[3]),legacy=new File(args[4]);int checks=0;
        for(int sdk:new int[]{26,35}){if(!ReleaseApkVerifier.signer(valid,expected,expected,sdk).equals(expected))throw new AssertionError();checks++;}
        for(File file:new File[]{changed,other,legacy}){try{ReleaseApkVerifier.signer(file,expected,expected,35);throw new AssertionError("accepted unsafe APK");}catch(Exception ok){checks++;}}
        for(String declared:new String[]{null,"b".repeat(64)}){try{ReleaseApkVerifier.signer(valid,expected,declared,35);throw new AssertionError("accepted invalid signer");}catch(Exception ok){checks++;}}
        try{ReleaseApkVerifier.signer(valid,expected,expected,25);throw new AssertionError("accepted unsupported SDK");}catch(Exception ok){checks++;}
        System.out.println("{\"checks\":"+checks+"}");
    }
}
