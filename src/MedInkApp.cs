// -*- coding: utf-8 -*-
// MedInkApp.cs — 杏林词砚 (MedInk) Native Windows Desktop Shell
// True single-file PerMonitorV2 High-DPI WPF + Edge WebView2 application
// Built-in offline English SpeechSynthesizer (System.Speech), atomic local persistence + rolling daily backups

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Speech.Synthesis;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shell;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using WinForms = System.Windows.Forms;

namespace MedInk
{
    public static class Program
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool SetDllDirectory(string lpPathName);

        [DllImport("shell32.dll", SetLastError = true)]
        private static extern void SetCurrentProcessExplicitAppUserModelID([MarshalAs(UnmanagedType.LPWStr)] string AppID);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("shcore.dll")]
        private static extern int SetProcessDpiAwareness(int awareness);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDPIAware();

        private static void EnablePerMonitorDpiAwareness()
        {
            try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch { }
            try { if (SetProcessDpiAwareness(2) == 0) return; } catch { }
            try { SetProcessDPIAware(); } catch { }
        }

        private static string s_appDataDir;
        private static readonly Dictionary<string, Assembly> s_loaded = new Dictionary<string, Assembly>(StringComparer.OrdinalIgnoreCase);

        [STAThread]
        public static int Main(string[] args)
        {
            EnablePerMonitorDpiAwareness();
            try { SetCurrentProcessExplicitAppUserModelID("MedInk.ClinicalLexicon.Desktop.v1"); } catch { }

            AppDomain.CurrentDomain.UnhandledException += (s, e) =>
            {
                try
                {
                    WinForms.MessageBox.Show(
                        "杏林词砚启动异常：\n" + Convert.ToString(e.ExceptionObject),
                        "杏林词砚 · MedInk",
                        WinForms.MessageBoxButtons.OK,
                        WinForms.MessageBoxIcon.Error);
                }
                catch { }
            };

            try
            {
                s_appDataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "MedInk");
                string nativeDir = Path.Combine(s_appDataDir, @"runtime\win-x64");
                Directory.CreateDirectory(nativeDir);

                ExtractResourceToFile("MedInk.Wv2Loader", Path.Combine(nativeDir, "WebView2Loader.dll"));
                SetDllDirectory(nativeDir);
                AppDomain.CurrentDomain.AssemblyResolve += OnAssemblyResolve;

                return AppBoot.Run(args ?? new string[0], s_appDataDir);
            }
            catch (Exception ex)
            {
                WinForms.MessageBox.Show(
                    "初始化失败：\n" + ex.Message + "\n\n请确认系统已安装 64 位 Windows 10/11 与 WebView2 Runtime。",
                    "杏林词砚 · MedInk",
                    WinForms.MessageBoxButtons.OK,
                    WinForms.MessageBoxIcon.Error);
                return 1;
            }
        }

        private static void ExtractResourceToFile(string resourceName, string targetPath)
        {
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName))
            {
                if (s == null) return;
                using (var ms = new MemoryStream())
                {
                    s.CopyTo(ms);
                    byte[] bytes = ms.ToArray();
                    if (File.Exists(targetPath) && new FileInfo(targetPath).Length == bytes.Length)
                        return;
                    File.WriteAllBytes(targetPath, bytes);
                }
            }
        }

        private static Assembly OnAssemblyResolve(object sender, ResolveEventArgs args)
        {
            try
            {
                string shortName = new AssemblyName(args.Name).Name;
                Assembly cached;
                if (s_loaded.TryGetValue(shortName, out cached)) return cached;

                string resKey = null;
                if (shortName.Equals("Microsoft.Web.WebView2.Core", StringComparison.OrdinalIgnoreCase))
                    resKey = "MedInk.Wv2Core";
                else if (shortName.Equals("Microsoft.Web.WebView2.Wpf", StringComparison.OrdinalIgnoreCase))
                    resKey = "MedInk.Wv2Wpf";

                if (resKey != null)
                {
                    using (Stream rs = Assembly.GetExecutingAssembly().GetManifestResourceStream(resKey))
                    {
                        if (rs != null)
                        {
                            using (var ms = new MemoryStream())
                            {
                                rs.CopyTo(ms);
                                Assembly asm = Assembly.Load(ms.ToArray());
                                s_loaded[shortName] = asm;
                                return asm;
                            }
                        }
                    }
                }
            }
            catch { }
            return null;
        }
    }

    internal static class AppBoot
    {
        public static int Run(string[] args, string appDataDir)
        {
            bool selfTest = false;
            bool selfTestReadOnly = false;
            foreach (string a in args)
            {
                if (string.Equals(a, "--selftest", StringComparison.OrdinalIgnoreCase))
                    selfTest = true;
                else if (string.Equals(a, "--selftest-readonly", StringComparison.OrdinalIgnoreCase))
                    selfTestReadOnly = true;
            }

            if (selfTest || selfTestReadOnly)
                return RunSelfTest(appDataDir, selfTestReadOnly);

            bool createdNew;
            Mutex singleMutex = null;
            EventWaitHandle wakeEvent = null;
            try
            {
                singleMutex = new Mutex(true, "Local\\MedInk_SingleInstance_Mutex_v1", out createdNew);
                wakeEvent = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\MedInk_WakeEvent_v1");
                if (!createdNew)
                {
                    try { wakeEvent.Set(); } catch { }
                    return 0;
                }
            }
            catch { }

            var app = new Application();
            var win = new MedInkWindow(appDataDir, wakeEvent);
            app.Run(win);

            if (singleMutex != null)
            {
                try { singleMutex.ReleaseMutex(); singleMutex.Dispose(); } catch { }
            }
            return win.ExitCode;
        }

        private static int RunSelfTest(string appDataDir, bool readOnlyMode)
        {
            try
            {
                try { Console.OutputEncoding = Encoding.UTF8; } catch { }
                string wv2Ver = CoreWebView2Environment.GetAvailableBrowserVersionString();
                string uiHtml = LoadEmbeddedText("MedInk.UIHtml");
                bool ioOk = true;
                if (!readOnlyMode)
                {
                    string stateFile = Path.Combine(appDataDir, "selftest_probe.tmp");
                    Directory.CreateDirectory(appDataDir);
                    File.WriteAllText(stateFile, "{\"ok\":true}", new UTF8Encoding(false));
                    ioOk = File.Exists(stateFile);
                    try { File.Delete(stateFile); } catch { }
                }

                int voices = 0;
                try
                {
                    using (var synth = new SpeechSynthesizer())
                    {
                        voices = synth.GetInstalledVoices().Count;
                    }
                }
                catch { }

                bool hasFsrs = !string.IsNullOrEmpty(uiHtml) && uiHtml.Contains("MedInkFSRS");
                bool hasLexicon = !string.IsNullOrEmpty(uiHtml) && uiHtml.Contains("pathogenesis");
                Console.WriteLine(string.Format(
                    "MEDINK_SELFTEST_OK wv2={0} ui_bytes={1} fsrs={2} lexicon={3} io={4} readonly={5} tts_voices={6}",
                    wv2Ver, uiHtml != null ? uiHtml.Length : 0, hasFsrs, hasLexicon, ioOk, readOnlyMode, voices));
                return (!string.IsNullOrEmpty(wv2Ver) && hasFsrs && hasLexicon && ioOk) ? 0 : 2;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("MEDINK_SELFTEST_ERR: " + ex);
                return 1;
            }
        }

        public static string LoadEmbeddedText(string resName)
        {
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(resName))
            {
                if (s == null) return "";
                using (var sr = new StreamReader(s, Encoding.UTF8))
                {
                    return sr.ReadToEnd();
                }
            }
        }
    }

    public class MedInkWindow : Window
    {
        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int Msg, int wParam, int lParam);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        private readonly string _appDataDir;
        private readonly string _statePath;
        private readonly string _backupDir;
        private readonly WebView2 _webView;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        private static readonly Encoding s_utf8NoBom = new UTF8Encoding(false);
        private readonly object _ttsLock = new object();
        private SpeechSynthesizer _synth;
        private string _enVoiceName;
        private volatile bool _disposed;

        public int ExitCode { get; private set; }

        public MedInkWindow(string appDataDir, EventWaitHandle wakeEvent)
        {
            _appDataDir = appDataDir;
            Directory.CreateDirectory(_appDataDir);
            _statePath = Path.Combine(_appDataDir, "medink_state.json");
            _backupDir = Path.Combine(_appDataDir, "backups");
            Directory.CreateDirectory(_backupDir);

            Title = "杏林词砚 · MedInk";
            Width = 1180;
            Height = 780;
            MinWidth = 900;
            MinHeight = 620;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            Background = new SolidColorBrush(System.Windows.Media.Color.FromRgb(0xEF, 0xE7, 0xDA));
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Display);
            RenderOptions.SetBitmapScalingMode(this, BitmapScalingMode.HighQuality);

            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.CanResize;
            var chrome = new WindowChrome
            {
                CaptionHeight = 0,
                CornerRadius = new CornerRadius(10),
                GlassFrameThickness = new Thickness(1),
                ResizeBorderThickness = new Thickness(6),
                UseAeroCaptionButtons = false
            };
            WindowChrome.SetWindowChrome(this, chrome);

            _webView = new WebView2
            {
                DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, 239, 231, 218)
            };
            Content = _webView;

            InitOfflineTts();
            if (wakeEvent != null) StartWakeListener(wakeEvent);

            SourceInitialized += OnSourceInitialized;
            Loaded += OnWindowLoaded;
            Closed += OnWindowClosed;
            StateChanged += (s, e) =>
            {
                // Compensate for Windows borderless maximized 7px overscan so top titlebar is never clipped
                BorderThickness = (WindowState == WindowState.Maximized) ? new Thickness(7) : new Thickness(0);
                PushWindowState();
            };
        }

        private void InitOfflineTts()
        {
            try
            {
                _synth = new SpeechSynthesizer();
                _synth.SetOutputToDefaultAudioDevice();
                foreach (var v in _synth.GetInstalledVoices())
                {
                    if (!v.Enabled) continue;
                    string culture = v.VoiceInfo.Culture != null ? v.VoiceInfo.Culture.Name : "";
                    if (culture.StartsWith("en", StringComparison.OrdinalIgnoreCase))
                    {
                        _enVoiceName = v.VoiceInfo.Name;
                        _synth.SelectVoice(_enVoiceName);
                        break;
                    }
                }
            }
            catch
            {
                _synth = null;
            }
        }

        private void SpeakOffline(string text, double rateFactor)
        {
            if (string.IsNullOrWhiteSpace(text)) return;
            lock (_ttsLock)
            {
                if (_synth == null) return;
                try
                {
                    _synth.SpeakAsyncCancelAll();
                    // rateFactor: 0.75 -> -3, 1.0 -> 0, 1.15 -> +1
                    int sapiRate = (int)Math.Round((rateFactor - 1.0) * 10.0);
                    if (sapiRate < -6) sapiRate = -6;
                    if (sapiRate > 4) sapiRate = 4;
                    _synth.Rate = sapiRate;
                    _synth.Volume = 95;
                    _synth.SpeakAsync(text.Trim());
                }
                catch { }
            }
        }

        private void StartWakeListener(EventWaitHandle wakeEvent)
        {
            var t = new Thread(() =>
            {
                while (!_disposed)
                {
                    try
                    {
                        if (wakeEvent.WaitOne(800))
                        {
                            Dispatcher.BeginInvoke(new Action(() =>
                            {
                                if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
                                Activate();
                                var hwnd = new WindowInteropHelper(this).Handle;
                                if (hwnd != IntPtr.Zero) SetForegroundWindow(hwnd);
                            }));
                        }
                    }
                    catch { break; }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private void OnSourceInitialized(object sender, EventArgs e)
        {
            try
            {
                var hwnd = new WindowInteropHelper(this).Handle;
                if (hwnd != IntPtr.Zero)
                {
                    int pref = 2; // DWMWCP_ROUND
                    DwmSetWindowAttribute(hwnd, 33, ref pref, sizeof(int));
                }
            }
            catch { }
        }

        private async void OnWindowLoaded(object sender, RoutedEventArgs e)
        {
            try
            {
                string userDataDir = Path.Combine(_appDataDir, "wv2_profile");
                Directory.CreateDirectory(userDataDir);
                var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
                await _webView.EnsureCoreWebView2Async(env);

                var s = _webView.CoreWebView2.Settings;
                s.AreDefaultContextMenusEnabled = false;
                s.AreDevToolsEnabled = false;
                s.IsStatusBarEnabled = false;
                s.IsZoomControlEnabled = false;

                _webView.CoreWebView2.WebMessageReceived += OnWebMessageReceived;

                string uiHtml = AppBoot.LoadEmbeddedText("MedInk.UIHtml");
                // Isolate static web assets into dedicated www/ subdirectory so user state JSON is never exposed via virtual host
                string wwwDir = Path.Combine(_appDataDir, "www");
                Directory.CreateDirectory(wwwDir);
                string runtimeHtmlPath = Path.Combine(wwwDir, "index.html");
                File.WriteAllText(runtimeHtmlPath, uiHtml, s_utf8NoBom);
                _webView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                    "medink.local",
                    wwwDir,
                    CoreWebView2HostResourceAccessKind.DenyCors);
                _webView.Source = new Uri("https://medink.local/index.html");
            }
            catch (Exception ex)
            {
                WinForms.MessageBox.Show(
                    "界面引擎初始化失败：\n" + ex.Message,
                    "杏林词砚 · MedInk",
                    WinForms.MessageBoxButtons.OK,
                    WinForms.MessageBoxIcon.Error);
                ExitCode = 1;
                Close();
            }
        }

        private void PostToWeb(object payload)
        {
            try
            {
                if (_webView != null && _webView.CoreWebView2 != null)
                {
                    _webView.CoreWebView2.PostWebMessageAsJson(_json.Serialize(payload));
                }
            }
            catch { }
        }

        private void PushWindowState()
        {
            PostToWeb(new Dictionary<string, object>
            {
                { "type", "windowState" },
                { "maximized", WindowState == WindowState.Maximized },
                { "topmost", Topmost }
            });
        }

        private void SaveStateAtomic(string jsonText)
        {
            string tmp = _statePath + ".tmp";
            File.WriteAllText(tmp, jsonText, s_utf8NoBom);
            if (File.Exists(_statePath))
                File.Replace(tmp, _statePath, _statePath + ".bak", true);
            else
                File.Move(tmp, _statePath);

            // Rolling daily backup (once per day)
            try
            {
                string dayBak = Path.Combine(_backupDir, "medink_" + DateTime.Now.ToString("yyyyMMdd") + ".json");
                if (!File.Exists(dayBak))
                    File.Copy(_statePath, dayBak, true);
            }
            catch { }
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                string msgOrigin = e != null ? (e.Source ?? "") : "";
                string topOrigin = (_webView != null && _webView.CoreWebView2 != null) ? (_webView.CoreWebView2.Source ?? "") : "";
                if (!msgOrigin.StartsWith("https://medink.local/", StringComparison.OrdinalIgnoreCase) ||
                    !topOrigin.StartsWith("https://medink.local/", StringComparison.OrdinalIgnoreCase))
                    return;
                var msg = _json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
                if (msg == null || !msg.ContainsKey("type")) return;
                string type = Convert.ToString(msg["type"]);
                string reqId = msg.ContainsKey("reqId") ? Convert.ToString(msg["reqId"]) : "";

                if (type == "ready")
                {
                    string saved = File.Exists(_statePath) ? File.ReadAllText(_statePath, Encoding.UTF8) : "";
                    PostToWeb(new Dictionary<string, object>
                    {
                        { "type", "initData" },
                        { "stateJson", saved },
                        { "dataDir", _appDataDir },
                        { "ttsAvailable", _synth != null },
                        { "voiceName", _enVoiceName ?? "" },
                        { "maximized", WindowState == WindowState.Maximized },
                        { "topmost", Topmost }
                    });
                }
                else if (type == "saveState")
                {
                    string data = msg.ContainsKey("stateJson") ? Convert.ToString(msg["stateJson"]) : "{}";
                    SaveStateAtomic(data);
                    if (!string.IsNullOrEmpty(reqId))
                        PostToWeb(new Dictionary<string, object> { { "type", "ack" }, { "reqId", reqId }, { "ok", true } });
                }
                else if (type == "speak")
                {
                    string text = msg.ContainsKey("text") ? Convert.ToString(msg["text"]) : "";
                    double rate = 1.0;
                    if (msg.ContainsKey("rate")) double.TryParse(Convert.ToString(msg["rate"]), out rate);
                    SpeakOffline(text, rate);
                }
                else if (type == "setThemeBg")
                {
                    string hex = msg.ContainsKey("hex") ? Convert.ToString(msg["hex"]) : "#f5efe6";
                    bool isDark = msg.ContainsKey("dark") && Convert.ToBoolean(msg["dark"]);
                    ApplyNativeThemeHint(hex, isDark);
                }
                else if (type == "winDrag")
                {
                    var hwnd = new WindowInteropHelper(this).Handle;
                    if (hwnd != IntPtr.Zero)
                    {
                        ReleaseCapture();
                        SendMessage(hwnd, 0xA1, 0x2, 0);
                    }
                }
                else if (type == "winControl")
                {
                    string cmd = msg.ContainsKey("cmd") ? Convert.ToString(msg["cmd"]) : "";
                    if (cmd == "min") WindowState = WindowState.Minimized;
                    else if (cmd == "max") WindowState = (WindowState == WindowState.Maximized) ? WindowState.Normal : WindowState.Maximized;
                    else if (cmd == "close") Close();
                    else if (cmd == "pin") { Topmost = !Topmost; PushWindowState(); }
                }
                else if (type == "exportBackup")
                {
                    string data = msg.ContainsKey("stateJson") ? Convert.ToString(msg["stateJson"]) : "{}";
                    using (var dlg = new WinForms.SaveFileDialog())
                    {
                        dlg.Title = "导出杏林词砚学习记录备份";
                        dlg.Filter = "JSON 备份文件 (*.json)|*.json";
                        dlg.FileName = "MedInk_Backup_" + DateTime.Now.ToString("yyyyMMdd_HHmm") + ".json";
                        if (dlg.ShowDialog() == WinForms.DialogResult.OK)
                        {
                            File.WriteAllText(dlg.FileName, data, s_utf8NoBom);
                            PostToWeb(new Dictionary<string, object> { { "type", "toast" }, { "text", "已导出备份：" + Path.GetFileName(dlg.FileName) } });
                        }
                    }
                }
                else if (type == "importBackup")
                {
                    using (var dlg = new WinForms.OpenFileDialog())
                    {
                        dlg.Title = "导入杏林词砚学习记录备份";
                        dlg.Filter = "JSON 备份文件 (*.json)|*.json";
                        if (dlg.ShowDialog() == WinForms.DialogResult.OK)
                        {
                            string raw = File.ReadAllText(dlg.FileName, Encoding.UTF8);
                            PostToWeb(new Dictionary<string, object> { { "type", "importedBackup" }, { "stateJson", raw } });
                        }
                    }
                }
            }
            catch { }
        }

        private void ApplyNativeThemeHint(string hex, bool isDark)
        {
            try
            {
                if (!string.IsNullOrEmpty(hex) && hex.StartsWith("#") && hex.Length == 7)
                {
                    byte r = Convert.ToByte(hex.Substring(1, 2), 16);
                    byte g = Convert.ToByte(hex.Substring(3, 2), 16);
                    byte b = Convert.ToByte(hex.Substring(5, 2), 16);
                    Background = new SolidColorBrush(System.Windows.Media.Color.FromRgb(r, g, b));
                    if (_webView != null)
                        _webView.DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, r, g, b);
                }
                var hwnd = new WindowInteropHelper(this).Handle;
                if (hwnd != IntPtr.Zero)
                {
                    int val = isDark ? 1 : 0;
                    DwmSetWindowAttribute(hwnd, 20, ref val, sizeof(int));
                }
            }
            catch { }
        }

        private void OnWindowClosed(object sender, EventArgs e)
        {
            _disposed = true;
            lock (_ttsLock)
            {
                try { if (_synth != null) { _synth.SpeakAsyncCancelAll(); _synth.Dispose(); _synth = null; } } catch { }
            }
        }
    }
}
