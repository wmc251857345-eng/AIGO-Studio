using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

internal sealed class LauncherContext : ApplicationContext
{
#if LAUNCHER_TEST
    private const int Port = 39481;
#else
    private const int Port = 39321;
#endif
    private static readonly string BaseUrl = "http://127.0.0.1:" + Port + "/";
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RunValueName = "AigoStudio";
#if LAUNCHER_TEST
    private const string MutexName = @"Local\AigoStudio.Launcher.LifecycleFixture";
#else
    private const string MutexName = @"Local\AigoStudio.Launcher";
#endif
    private readonly NotifyIcon tray;
    private readonly ToolStripMenuItem startupItem;
    private readonly ToolStripMenuItem minimizedItem;
    private readonly Icon trayIcon;
    private volatile Process serverProcess;
    private volatile bool exiting;
    private volatile bool maintenance;
    private Control ui;
    private System.Threading.Timer monitor;
    private int monitorBusy;
    private int misses;
    private long retireRequestedAt;
    private const int MonitorIntervalMs = 1000;
    private bool readyForMessageLoop;

    private LauncherContext(bool ownsMutex)
    {
        var menu = new ContextMenuStrip();
        menu.Items.Add("打开控制台", null, delegate { OpenConsole(); });
        menu.Items.Add("重启工作室服务", null, delegate { RestartServer(); });
        menu.Items.Add(new ToolStripSeparator());
        startupItem = new ToolStripMenuItem("开机启动") { CheckOnClick = true };
        startupItem.Checked = IsStartupEnabled();
        startupItem.Click += delegate {
            minimizedItem.Enabled = startupItem.Checked;
            SetStartup(startupItem.Checked);
        };
        menu.Items.Add(startupItem);
        minimizedItem = new ToolStripMenuItem("开机启动时最小化") { CheckOnClick = true };
        minimizedItem.Checked = IsStartupMinimized();
        minimizedItem.Enabled = startupItem.Checked;
        minimizedItem.Click += delegate { SetStartupMinimized(minimizedItem.Checked); };
        menu.Items.Add(minimizedItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("当前驱动状态", null, delegate { try { Process.Start("notepad.exe", "\"" + Path.Combine(Here, "backend-status.txt") + "\""); } catch { } });
        menu.Items.Add("退出", null, delegate { ExitStudio(); });

        trayIcon = LoadIcon();
        tray = new NotifyIcon {
            Icon = trayIcon,
            Text = "AIGO Studio",
            ContextMenuStrip = menu,
#if LAUNCHER_TEST
            Visible = false
#else
            Visible = true
#endif
        };
        tray.DoubleClick += delegate { OpenConsole(); };

        if (!ownsMutex)
        {
            DateTime waitUntil = DateTime.UtcNow.AddSeconds(12);
            while (DateTime.UtcNow < waitUntil && !IsOurServerRunning() && !CanConnectToPort()) Thread.Sleep(250);
            if (IsOurServerRunning()) { if (!HasArgument("/minimized") && !HasArgument("--minimized")) LaunchBrowser(); }
            else if (CanConnectToPort()) ShowNotice("端口 39321 已被其他程序占用。请先退出旧版 AIGO Studio。旧程序未被关闭。", true);
            DisposeTray();
            return;
        }

        bool minimized = HasArgument("/minimized") || HasArgument("--minimized");
        if (!EnsureServer()) { DisposeTray(); return; }
        ui = new Control();
        // Force a WinForms handle on the STA so BeginInvoke can marshal from the watchdog.
        IntPtr unused = ui.Handle;
        monitor = new System.Threading.Timer(WatchService, null, MonitorIntervalMs, MonitorIntervalMs);
        readyForMessageLoop = true;
        if (!minimized) LaunchBrowser();
#if LAUNCHER_TEST
        if (HasArgument("/test-block-ui")) ui.BeginInvoke((Action)delegate { Thread.Sleep(20000); });
        if (HasArgument("/test-tray-exit")) ui.BeginInvoke((Action)delegate { ExitStudio(); });
#endif
    }

    public static void Run(string[] args)
    {
        using (var mutex = new Mutex(false, MutexName))
        {
            bool owns = AcquireStartupMutex(mutex);
            try
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (var context = new LauncherContext(owns))
                    if (context.readyForMessageLoop) Application.Run(context);
            }
            finally
            {
                if (owns) mutex.ReleaseMutex();
            }
        }
    }


    private static bool AcquireStartupMutex(Mutex mutex)
    {
        // Overlap with clean shutdown without attaching a second controller.
        DateTime end = DateTime.UtcNow.AddSeconds(8);
        do
        {
            try { if (mutex.WaitOne(200)) return true; }
            catch (AbandonedMutexException) { return true; }
            if (CanConnectToPort()) return false;
        } while (DateTime.UtcNow < end);
        return false;
    }

    // The watchdog must not depend on a desktop/tray message arriving.
    // A slow HTTP health response is not an exit: require a closed TCP port
    // AND no live app-owned service for two separate observations.
    private void WatchService(object unused)
    {
        if (exiting || Interlocked.Exchange(ref monitorBusy, 1) == 1) return;
        try
        {
            if (exiting || ServiceIsAlive())
            {
                misses = 0;
                retireRequestedAt = 0;
                return;
            }
            if (++misses < 2) return;
            long now = Stopwatch.GetTimestamp();
            if (retireRequestedAt == 0)
            {
                retireRequestedAt = now;
                ui.BeginInvoke((Action)RetireIfServiceGone);
                return;
            }
            // A stuck WinForms pump cannot dispose its own NotifyIcon. If it
            // has not processed the retire callback after two seconds, retire
            // this launcher process only, with a fresh liveness check.
            if ((now - retireRequestedAt) / (double)Stopwatch.Frequency >= 2 && !exiting && !ServiceIsAlive())
                Environment.Exit(0);
        }
        catch (ObjectDisposedException) { }
        catch (InvalidOperationException) { }
        finally { Interlocked.Exchange(ref monitorBusy, 0); }
    }

    private bool ServiceIsAlive()
    {
        if (maintenance || CanConnectToPort()) return true;
        Process owned = serverProcess;
        if (owned == null) return false;
        try { return !owned.HasExited; }
        catch (InvalidOperationException) { return maintenance; }
        catch { return true; } // No process ownership evidence, do not exit.
    }

    private void RetireIfServiceGone()
    {
        if (exiting || ServiceIsAlive()) return;
        exiting = true;
        DisposeTray();
        ExitThread();
    }

    private void DisposeTray()
    {
        var timer = monitor;
        if (timer != null) timer.Dispose();
        tray.Visible = false;
        tray.Dispose();
        if (trayIcon != SystemIcons.Application) trayIcon.Dispose();
        if (ui != null) ui.Dispose();
    }


    private const int StartBudgetMs = 12000;
    private string nativeOwner;
    private int usingFallback;
    private string Here { get { return AppDomain.CurrentDomain.BaseDirectory; } }
    private string OriginalDir { get { return Path.GetFullPath(Path.Combine(Here, "..", "..", "studio")); } }

    private void State(string mode, string reason)
    {
        try {
            string f = Path.Combine(Here, "backend-status.txt");
            string line = DateTimeOffset.Now.ToString("o") + " " + mode + " " + reason;
            File.WriteAllText(f, line + Environment.NewLine, Encoding.UTF8);
            File.AppendAllText(Path.Combine(Here, "backend-history.txt"), line + Environment.NewLine, Encoding.UTF8);
        } catch { }
    }

    private string ReadStatus(string path)
    {
        try {
            var req = CreateRequest(BaseUrl + path, "GET", 500);
            using (var resp = req.GetResponse())
            using (var buf = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                return buf.ReadToEnd();
        } catch { return ""; }
    }

    private Process StartManaged(string directory, bool direct)
    {
        string script = Path.Combine(directory, "server.js");
        string node = Path.Combine(directory, "node.exe");
        if (!File.Exists(script) || !File.Exists(node)) throw new FileNotFoundException("找不到 AIGO Studio 运行文件");
        var start = new ProcessStartInfo(node, "\"" + script + "\"" + (direct ? " --managed-direct" : ""));
        start.WorkingDirectory = directory;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        if (direct) {
            nativeOwner = Guid.NewGuid().ToString("N");
            start.EnvironmentVariables["AIGO_DIRECT_OWNER"] = nativeOwner;
        }
        return Process.Start(start);
    }

    private bool WaitForNativeHandles()
    {
        var sw = Stopwatch.StartNew();
        do {
            bool any = false;
            foreach (var p in Process.GetProcessesByName("DirectHid")) {
                using (p)
                    try {
                        if (String.Equals(p.MainModule.FileName, Path.Combine(Here, "DirectHid.exe"), StringComparison.OrdinalIgnoreCase))
                            any = true;
                    } catch (InvalidOperationException) { }
                      catch { return false; } // cannot prove the handles are free
            }
            if (!any) return true;
            Thread.Sleep(90);
        } while (sw.ElapsedMilliseconds < 2500);
        return false;
    }

    private bool StopOwnedNative()
    {
        Process p = serverProcess;
        bool ownsEndpoint = nativeOwner != null && ReadStatus("startup-owner") == nativeOwner;
        if (ownsEndpoint) SendExit();
        if (p != null) {
            try {
                if (!p.HasExited && !p.WaitForExit(1800)) {
                    // Only the specific child we launched; closing its pipe releases DirectHid.
                    p.Kill();
                    if (!p.WaitForExit(1700)) return false;
                }
            } catch { return false; }
            p.Dispose();
            serverProcess = null;
        }
        if (!WaitForNativeHandles()) return false;
        WaitForPortToClose(2200);
        return !CanConnectToPort();
    }

    private bool EnsureServer()
    {
        if (IsOurServerRunning()) return true;
        if (CanConnectToPort())
        {
            State("BLOCKED", "port owned by an unrelated service; untouched");
            ShowNotice("端口被占用，未启动第二套后端。", true);
            return false;
        }
        string reason = "等待两块屏的握手回执与首帧超时";
        try {
            State("DIRECT-STARTING", "waiting for two ACK sequences and both first frames");
            serverProcess = StartManaged(Here, true);
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < StartBudgetMs && !serverProcess.HasExited) {
                if (ReadStatus("startup-owner") == nativeOwner) {
                    string result = ReadStatus("startup-ready");
                    if (result == "AIGO-DIRECT-READY" || result == "AIGO-DIRECT-READY-PAUSED") {
                        usingFallback = 0;
                        tray.Text = "AIGO Studio · Windows HID";
                        State("DIRECT", result);
                        return true;
                    }
                }
                Thread.Sleep(140);
            }
            if (serverProcess.HasExited) reason = "直驱进程未成功启动";
        } catch (Exception ex) { reason = "直驱启动错误：" + ex.Message; }
        State("DIRECT-NOT-READY", reason);
        if (!StopOwnedNative()) {
            State("BLOCKED", "could not verify port and handles were released; original was not started");
            ShowNotice("未能确认直驱已释放屏幕，未同时启动原版。可使用回退脚本。", true);
            return false;
        }
        try {
            serverProcess = StartManaged(OriginalDir, false);
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 12000 && !serverProcess.HasExited) {
                if (IsOurServerRunning()) {
                    usingFallback = 1;
                    tray.Text = "AIGO Studio · 兼容后端";
                    State("FALLBACK", reason + "，已启动原 RC2（是否亮屏以实物为准）");
                    ShowNotice("直驱启动未通过，已自动回到原 RC2 兼容后端。", false);
                    return true;
                }
                Thread.Sleep(150);
            }
        } catch (Exception ex) {
            State("FALLBACK-ERROR", ex.Message);
            ShowNotice("无法启动原 RC2 兼容后端。可从备份目录手动回退。", true);
            return false;
        }
        State("FALLBACK-ERROR", "original RC2 HTTP not ready");
        ShowNotice("原 RC2 兼容后端没有及时启动；请检查控制台和状态日志。", true);
        return false;
    }

    private void RestartServer()
    {
        maintenance = true;
        try { RestartManagedService(); }
        finally { maintenance = false; }
    }

    private void RestartManagedService()
    {
        if (IsOurServerRunning())
        {
            if (!SendExit())
            {
                ShowNotice("无法请求工作室服务退出。请检查本地服务后重试。", true);
                return;
            }
            WaitForPortToClose(5000);
        }
        if (CanConnectToPort())
        {
            ShowNotice("端口 39321 仍被占用。请先退出旧版 AIGO Studio。旧程序未被关闭。", true);
            return;
        }
        if (serverProcess != null)
        {
            try { serverProcess.Dispose(); } catch { }
            serverProcess = null;
        }
        if (EnsureServer()) LaunchBrowser();
    }

    private void OpenConsole()
    {
        maintenance = true;
        try { if (EnsureServer()) LaunchBrowser(); }
        finally { maintenance = false; }
    }

    private void LaunchBrowser()
    {
        string url = BaseUrl;
        string edge = FindEdge();
        try
        {
            if (!String.IsNullOrEmpty(edge))
                Process.Start(new ProcessStartInfo(edge, "--app=\"" + url + "\"") { UseShellExecute = true });
            else
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }
        catch (Exception ex) { ShowNotice("无法打开控制台浏览器。\r\n" + ex.Message, true); }
    }

    private void ExitStudio()
    {
        if (exiting) return;
        exiting = true;
        if (IsOurServerRunning() && !SendExit())
        {
            DialogResult answer = MessageBox.Show("无法确认工作室服务已退出。仍关闭托盘启动器吗？", "AIGO Studio",
                MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
            if (answer != DialogResult.Yes) { exiting = false; return; }
        }
        DisposeTray();
        ExitThread();
    }

    private static bool IsOurServerRunning()
    {
        try
        {
            HttpWebRequest request = CreateRequest(BaseUrl + "health", "GET", 900);
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                return response.StatusCode == HttpStatusCode.OK && reader.ReadToEnd() == "AIGO-STUDIO";
        }
        catch { return false; }
    }

    private static bool SendExit()
    {
        try
        {
            HttpWebRequest request = CreateRequest(BaseUrl + "exit", "POST", 1500);
            request.Headers.Add("X-Studio", "1");
            request.ContentLength = 0;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                return (int)response.StatusCode >= 200 && (int)response.StatusCode < 300;
        }
        catch { return false; }
    }

    private static HttpWebRequest CreateRequest(string url, string method, int timeout)
    {
        HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
        request.Method = method;
        request.Timeout = timeout;
        request.ReadWriteTimeout = timeout;
        request.Proxy = null;
        request.KeepAlive = false;
        return request;
    }

    private static bool CanConnectToPort()
    {
        using (TcpClient client = new TcpClient())
        {
            try
            {
                IAsyncResult result = client.BeginConnect("127.0.0.1", Port, null, null);
                using (var ready = result.AsyncWaitHandle)
                    if (!ready.WaitOne(400)) return false;
                client.EndConnect(result);
                return client.Connected;
            }
            catch { return false; }
        }
    }

    private static void WaitForPortToClose(int timeoutMs)
    {
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        while (DateTime.UtcNow < deadline && CanConnectToPort()) Thread.Sleep(100);
    }

    private static string FindEdge()
    {
        string[] candidates = new string[] {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft", "Edge", "Application", "msedge.exe")
        };
        foreach (string candidate in candidates) if (File.Exists(candidate)) return candidate;
        return null;
    }

    private static Icon LoadIcon()
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string[] candidates = new string[] {
            Path.Combine(baseDir, "assets", "studio.ico"),
            Path.GetFullPath(Path.Combine(baseDir, "..", "assets", "studio.ico"))
        };
        foreach (string file in candidates)
        {
            try { if (File.Exists(file)) return new Icon(file); } catch { }
        }
        try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { return SystemIcons.Application; }
    }

    private bool IsStartupEnabled()
    {
        using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKey, false))
            return key != null && key.GetValue(RunValueName) != null;
    }

    private bool IsStartupMinimized()
    {
        using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKey, false))
        {
            object value = key == null ? null : key.GetValue(RunValueName);
            return value != null && value.ToString().IndexOf("/minimized", StringComparison.OrdinalIgnoreCase) >= 0;
        }
    }

    private void SetStartup(bool enabled)
    {
        try
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (enabled)
                {
                    string exe = "\"" + Application.ExecutablePath + "\"";
                    key.SetValue(RunValueName, exe + (minimizedItem.Checked ? " /minimized" : ""), RegistryValueKind.String);
                }
                else key.DeleteValue(RunValueName, false);
            }
        }
        catch (Exception ex) { ShowNotice("无法更新当前用户的开机启动设置。\r\n" + ex.Message, true); }
    }

    private void SetStartupMinimized(bool minimized)
    {
        if (!startupItem.Checked) return;
        SetStartup(true);
    }

    private void ShowNotice(string text, bool error)
    {
        if (HasArgument("/minimized") || HasArgument("--minimized"))
        {
            tray.BalloonTipTitle = "AIGO Studio";
            tray.BalloonTipText = text.Length > 240 ? text.Substring(0, 237) + "..." : text;
            tray.BalloonTipIcon = error ? ToolTipIcon.Error : ToolTipIcon.Info;
            tray.ShowBalloonTip(6000);
        }
        else MessageBox.Show(text, "AIGO Studio", MessageBoxButtons.OK, error ? MessageBoxIcon.Warning : MessageBoxIcon.Information);
    }

    private static bool HasArgument(string value)
    {
        foreach (string arg in Environment.GetCommandLineArgs())
            if (String.Equals(arg, value, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }
}

internal static class Launcher
{
    [STAThread]
    private static void Main(string[] args)
    {
        LauncherContext.Run(args);
    }
}
