using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

// AIGO Studio 单文件启动壳：把追加在自身末尾的 ZIP 解压到用户目录后启动托盘程序。
// 无需管理员权限，不写系统目录，首次运行约需数秒。
static class AppHost
{
    const string Version = "1.0.0";

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            bool extractOnly = false;
            string[] pass = new string[args.Length];
            int count = 0;
            foreach (string arg in args)
            {
                if (String.Equals(arg, "/extract-only", StringComparison.OrdinalIgnoreCase)) { extractOnly = true; continue; }
                pass[count++] = arg;
            }
            if (count != pass.Length) Array.Resize(ref pass, count);

            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AIGO Studio");
            string appDir = Path.Combine(root, "app");
            string marker = Path.Combine(appDir, ".payload");
            if (!File.Exists(marker) || File.ReadAllText(marker).Trim() != Version)
            {
                Extract(appDir);
                File.WriteAllText(marker, Version, Encoding.ASCII);
            }
            if (extractOnly) return 0;

            string exe = Path.Combine(appDir, "AigoStudio.exe");
            if (!File.Exists(exe)) throw new FileNotFoundException("找不到 AigoStudio.exe", exe);
            ProcessStartInfo start = new ProcessStartInfo(exe, Join(pass));
            start.UseShellExecute = false;
            start.WorkingDirectory = appDir;
            Process.Start(start);
            return 0;
        }
        catch (Exception ex)
        {
            try { MessageBox.Show("AIGO Studio 启动失败：\r\n" + ex.Message, "AIGO Studio", MessageBoxButtons.OK, MessageBoxIcon.Error); }
            catch { }
            return 1;
        }
    }

    static string Join(string[] args)
    {
        StringBuilder sb = new StringBuilder();
        foreach (string arg in args)
        {
            if (sb.Length > 0) sb.Append(' ');
            if (arg.Length > 0 && arg.IndexOfAny(new char[] { ' ', '\t', '"' }) < 0) sb.Append(arg);
            else sb.Append('"').Append(arg.Replace("\"", "\\\"")).Append('"');
        }
        return sb.ToString();
    }

    static void Extract(string dest)
    {
        string self = Assembly.GetExecutingAssembly().Location;
        long start;
        using (FileStream fs = new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.Read))
            start = FindZipStart(fs);
        Directory.CreateDirectory(dest);
        string root = Path.GetFullPath(dest);
        if (!root.EndsWith(Path.DirectorySeparatorChar.ToString())) root += Path.DirectorySeparatorChar;
        using (FileStream fs = new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.Read))
        using (SubStream sub = new SubStream(fs, start, fs.Length - start))
        using (ZipArchive zip = new ZipArchive(sub, ZipArchiveMode.Read))
        {
            foreach (ZipArchiveEntry entry in zip.Entries)
            {
                string rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                if (rel.Length == 0 || rel.EndsWith(Path.DirectorySeparatorChar.ToString())) continue;
                string full = Path.GetFullPath(Path.Combine(dest, rel));
                if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new IOException("安装包路径无效");
                Directory.CreateDirectory(Path.GetDirectoryName(full));
                entry.ExtractToFile(full, true);
            }
        }
    }

    // 追加式 ZIP：EOCD 记录中央目录相对 ZIP 起点的偏移，反推 ZIP 在 EXE 中的位置。
    static long FindZipStart(FileStream fs)
    {
        long total = fs.Length;
        int window = (int)Math.Min(total, 65557);
        byte[] tail = new byte[window];
        fs.Position = total - window;
        int read = 0;
        while (read < window) { int n = fs.Read(tail, read, window - read); if (n <= 0) break; read += n; }
        for (int i = read - 22; i >= 0; i--)
        {
            if (tail[i] != 0x50 || tail[i + 1] != 0x4b || tail[i + 2] != 0x05 || tail[i + 3] != 0x06) continue;
            uint cdSize = BitConverter.ToUInt32(tail, i + 12);
            uint cdOffset = BitConverter.ToUInt32(tail, i + 16);
            if (cdSize == 0xffffffff || cdOffset == 0xffffffff) throw new IOException("不支持 ZIP64 安装包");
            long eocd = total - window + i;
            long start = eocd - cdSize - cdOffset;
            if (start > 0 && start < total) return start;
        }
        throw new IOException("安装包数据损坏");
    }

    sealed class SubStream : Stream
    {
        readonly Stream inner;
        readonly long start;
        readonly long length;
        long position;
        public SubStream(Stream inner, long start, long length) { this.inner = inner; this.start = start; this.length = length; }
        public override bool CanRead { get { return true; } }
        public override bool CanSeek { get { return true; } }
        public override bool CanWrite { get { return false; } }
        public override long Length { get { return length; } }
        public override long Position { get { return position; } set { position = value; } }
        public override void Flush() { }
        public override int Read(byte[] buffer, int offset, int count)
        {
            long remain = length - position;
            if (remain <= 0) return 0;
            if (count > remain) count = (int)remain;
            inner.Position = start + position;
            int n = inner.Read(buffer, offset, count);
            position += n;
            return n;
        }
        public override long Seek(long offset, SeekOrigin origin)
        {
            long target = origin == SeekOrigin.Begin ? offset : origin == SeekOrigin.Current ? position + offset : length + offset;
            if (target < 0) throw new IOException("seek before start");
            position = target;
            return position;
        }
        public override void SetLength(long value) { throw new NotSupportedException(); }
        public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
    }
}
