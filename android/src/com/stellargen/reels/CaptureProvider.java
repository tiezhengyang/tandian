package com.stellargen.reels;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

/** Only camera captures in the app-private cache can be shared, by exact URI grant. */
public final class CaptureProvider extends ContentProvider {
    private static final String AUTHORITY = "com.stellargen.reels.capture";
    private static final String[] COLUMNS = {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};

    private static File directory(Context context) { return new File(context.getCacheDir(), "camera"); }

    static Uri create(Context context) throws IOException {
        File folder = directory(context);
        if (!folder.mkdirs() && !folder.isDirectory()) throw new IOException("Camera cache unavailable");
        File[] old = folder.listFiles();
        if (old != null) for (File file : old) {
            if (file.lastModified() < System.currentTimeMillis() - 86400000L) file.delete();
        }
        File file = File.createTempFile("shot-", ".jpg", folder);
        return new Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(file.getName()).build();
    }

    static File fileFor(Context context, Uri uri) throws FileNotFoundException {
        String name = uri.getLastPathSegment();
        if (!AUTHORITY.equals(uri.getAuthority()) || uri.getPathSegments().size() != 1 ||
                name == null || !name.matches("shot-[a-zA-Z0-9-]+\\.jpg")) {
            throw new FileNotFoundException("Invalid capture URI");
        }
        File file = new File(directory(context), name);
        if (!file.isFile()) throw new FileNotFoundException("Capture expired");
        return file;
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/jpeg"; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        int flags;
        switch (mode) {
            case "r": flags = ParcelFileDescriptor.MODE_READ_ONLY; break;
            case "w": case "wt": flags = ParcelFileDescriptor.MODE_WRITE_ONLY | ParcelFileDescriptor.MODE_TRUNCATE; break;
            case "rw": flags = ParcelFileDescriptor.MODE_READ_WRITE; break;
            case "rwt": flags = ParcelFileDescriptor.MODE_READ_WRITE | ParcelFileDescriptor.MODE_TRUNCATE; break;
            default: throw new FileNotFoundException("Unsupported mode");
        }
        return ParcelFileDescriptor.open(fileFor(getContext(), uri), flags);
    }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        String[] keys = projection == null ? COLUMNS : projection;
        MatrixCursor cursor = new MatrixCursor(keys);
        try {
            File file = fileFor(getContext(), uri);
            Object[] row = new Object[keys.length];
            for (int i = 0; i < keys.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(keys[i])) row[i] = file.getName();
                else if (OpenableColumns.SIZE.equals(keys[i])) row[i] = file.length();
            }
            cursor.addRow(row);
        } catch (FileNotFoundException ignored) { }
        return cursor;
    }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
}
