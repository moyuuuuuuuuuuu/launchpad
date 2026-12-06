package com.moyuu.launchpad;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.nio.file.Files;
import java.util.List;

/** One explicitly granted, immutable verified APK. No directories or write access. */
public final class ReleasePackageProvider extends ContentProvider {
    @Override public boolean onCreate(){return true;}
    private File file(Uri uri) throws FileNotFoundException {
        List<String> parts=uri.getPathSegments();
        if(getContext()==null||!"content".equals(uri.getScheme())||!(getContext().getPackageName()+".release-packages").equals(uri.getAuthority())||uri.getQuery()!=null||uri.getFragment()!=null||parts.size()!=2||!parts.get(0).equals("packages")||!parts.get(1).matches("[a-f0-9]{32}"))throw new FileNotFoundException("无效更新文件");
        try{File directory=new File(getContext().getNoBackupFilesDir(),"release-downloads"),file=new File(directory,parts.get(1)+".apk");if(Files.isSymbolicLink(directory.toPath())||Files.isSymbolicLink(file.toPath())||!file.isFile()||!file.getCanonicalFile().getParentFile().equals(directory.getCanonicalFile()))throw new FileNotFoundException("更新文件不可用");return file;}catch(Exception error){throw new FileNotFoundException("更新文件不可用");}
    }
    @Override public ParcelFileDescriptor openFile(Uri uri,String mode) throws FileNotFoundException {if(!"r".equals(mode))throw new FileNotFoundException("更新文件只读");return ParcelFileDescriptor.open(file(uri),ParcelFileDescriptor.MODE_READ_ONLY);}
    @Override public String getType(Uri uri){return "application/vnd.android.package-archive";}
    @Override public Cursor query(Uri uri,String[] projection,String selection,String[] arguments,String order){try{File file=file(uri);String[] columns=projection==null?new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE}:projection;MatrixCursor cursor=new MatrixCursor(columns);Object[] row=new Object[columns.length];for(int i=0;i<columns.length;i++)row[i]=OpenableColumns.DISPLAY_NAME.equals(columns[i])?"Launchpad-update.apk":OpenableColumns.SIZE.equals(columns[i])?file.length():null;cursor.addRow(row);return cursor;}catch(FileNotFoundException error){return null;}}
    @Override public Uri insert(Uri uri,ContentValues values){throw new UnsupportedOperationException("只读更新文件");}
    @Override public int update(Uri uri,ContentValues values,String selection,String[] args){throw new UnsupportedOperationException("只读更新文件");}
    @Override public int delete(Uri uri,String selection,String[] args){throw new UnsupportedOperationException("只读更新文件");}
}
