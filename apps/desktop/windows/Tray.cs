using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

sealed class DriveMenu : ApplicationContext {
    const string Title = "Classy Drive";
    readonly Dictionary<string,string> issues = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
    readonly NotifyIcon icon = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly RegistryKey settings = Registry.CurrentUser.CreateSubKey(@"Software\Classy\Drive");
    readonly Control ui = new Control();
    Process provider;
    string server, label, status = "Not connected", issue;
    bool offline, startupFailed, stopping, removing, quitting, connected;

    [STAThread]
    static void Main() {
        bool first;
        using (var single = new Mutex(true, @"Local\ClassyDriveMenu", out first)) {
            if (!first) return;
            Application.EnableVisualStyles();
            Application.Run(new DriveMenu());
        }
    }

    DriveMenu() {
        IntPtr handle = ui.Handle;
        icon.Text = Title;
        icon.Icon = SystemIcons.Application;
        icon.ContextMenuStrip = menu;
        icon.Visible = true;
        menu.Opening += delegate { UpdateMenu(); };
        server = settings.GetValue("Origin") as string;
        label = settings.GetValue("Device") as string;
        offline = "yes".Equals(settings.GetValue("Offline"));
        UpdateMenu();
        ui.BeginInvoke(new Action(delegate { if (Valid()) Resume(); else Setup(); }));
    }

    bool Valid() { return Valid(server, label); }

    static bool Valid(string server, string label) {
        Uri url;
        return Regex.IsMatch(server ?? "", @"^https?://") && Uri.TryCreate(server, UriKind.Absolute, out url)
            && (url.Scheme == "https" || (url.Scheme == "http" && (url.Host == "localhost" || url.Host == "127.0.0.1")))
            && url.AbsolutePath == "/" && url.UserInfo == "" && url.Query == "" && url.Fragment == ""
            && !Regex.IsMatch(server, "[\\s\\\"]") && Regex.IsMatch(label ?? "", @"\A[A-Za-z0-9-]{1,40}\z");
    }

    static string Ask(string caption, string initial, bool secret) {
        using (var form = new Form { Text = Title, ClientSize = new Size(390, 120),
                StartPosition = FormStartPosition.CenterScreen, FormBorderStyle = FormBorderStyle.FixedDialog,
                MinimizeBox = false, MaximizeBox = false }) {
            var input = new TextBox { Text = initial, UseSystemPasswordChar = secret, Left = 16, Top = 40, Width = 358 };
            var ok = new Button { Text = "Continue", Left = 288, Top = 78, Width = 86, DialogResult = DialogResult.OK };
            var cancel = new Button { Text = "Cancel", Left = 194, Top = 78, Width = 86, DialogResult = DialogResult.Cancel };
            form.Controls.AddRange(new Control[] { new Label { Text = caption, Left = 16, Top = 14, Width = 358 }, input, ok, cancel });
            form.AcceptButton = ok;
            form.CancelButton = cancel;
            return form.ShowDialog() == DialogResult.OK ? input.Text.Trim() : null;
        }
    }

    void Setup() {
        string address = Ask("Classy server URL", server ?? "https://", false);
        if (address == null) return;
        string device = Ask("Device label (letters, numbers or dashes)", label ?? "Desktop", false);
        if (device == null) return;
        if (!Valid(address, device)) { MessageBox.Show("Enter an HTTPS origin and a valid device label.", Title); return; }
        if (quitting || provider != null) return;
        label = device;
        server = new Uri(address).GetLeftPart(UriPartial.Authority);
        Resume();
    }

    void Item(string text, Action action) {
        menu.Items.Add(text, null, delegate { action(); });
    }

    void ReviewIssues() {
        using (var dialog = new Form { Text = "Sync issues", Width = 600, Height = 340, StartPosition = FormStartPosition.CenterScreen }) {
            var list = new ListView { Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true, MultiSelect = false };
            list.Columns.Add("File", 220);
            list.Columns.Add("Reason", 320);
            list.Columns.Add("Location", 350);
            foreach (var row in issues)
                list.Items.Add(new ListViewItem(new [] { Path.GetFileName(row.Key), row.Value, Path.GetDirectoryName(row.Key) }) { Tag = row.Key });
            var bar = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, FlowDirection = FlowDirection.RightToLeft };
            var retry = new Button { Text = "Retry", Enabled = connected };
            retry.Click += delegate {
                if (provider != null && !provider.HasExited && !stopping) {
                    Send(provider, "retry");
                    dialog.Close();
                }
            };
            var show = new Button { Text = "Show in Explorer", AutoSize = true };
            show.Click += delegate {
                if (list.SelectedItems.Count > 0) Process.Start("explorer.exe", "/select,\"" + list.SelectedItems[0].Tag + "\"");
            };
            bar.Controls.Add(retry);
            bar.Controls.Add(show);
            dialog.Controls.Add(list);
            dialog.Controls.Add(bar);
            dialog.ShowDialog();
        }
    }

    void UpdateMenu() {
        menu.Items.Clear();
        menu.Items.Add(issues.Count == 0 ? status : issues.Count + (issues.Count == 1 ? " file couldn’t sync" : " files couldn’t sync")).Enabled = false;
        if (issues.Count > 0) Item("View issues…", ReviewIssues);
        if (!String.IsNullOrEmpty(issue)) Item("Review issue", delegate { MessageBox.Show(issue, Title); });
        if (connected) Item("Open folder", delegate {
            Process.Start("explorer.exe", "\"" + Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Classy-" + label) + "\"");
        });
        if (provider == null) {
            if (Valid() && settings.GetValue("Device") != null) {
                Item("Resume", Resume);
                Item(offline ? "Use on demand" : "Make available offline", delegate {
                    offline = !offline;
                    settings.SetValue("Offline", offline ? "yes" : "no");
                });
                Item("Disconnect…", Disconnect);
            } else Item("Connect Drive…", Setup);
        } else if (connected && !stopping) Item("Pause", Stop);
        Item("Quit Drive", delegate { quitting = true; Stop(); });
    }

    void Disconnect() {
        if (MessageBox.Show("Back up pending edits. Remove this folder from Explorer and forget its token?", Title,
            MessageBoxButtons.OKCancel) == DialogResult.OK) Launch(true);
    }

    string ConnectedStatus() { return offline ? "Connected · Offline requested" : "Connected · On demand"; }
    void Resume() { Launch(false); }
    void Launch(bool disconnect) {
        if (provider != null || !Valid()) return;
        removing = disconnect;
        startupFailed = false;
        stopping = false;
        connected = false;
        issue = null;
        status = removing ? "Disconnecting…" : "Connecting…";
        var start = new ProcessStartInfo(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "classy-drive.exe"),
            server + " " + label + (removing ? " --disconnect" : offline ? " --offline" : "") + " --tray") {
            CreateNoWindow = true, UseShellExecute = false, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        try {
            var child = Process.Start(start);
            provider = child;
            child.OutputDataReceived += delegate(object sender, DataReceivedEventArgs line) {
                if (line.Data != null) ui.BeginInvoke((Action)delegate {
                    if (provider != child || stopping || child.HasExited) return;
                    var parts = line.Data.Split('\t');
                    if (parts.Length == 3 && parts[0] == "issue") {
                        bool fresh = !issues.ContainsKey(parts[1]);
                        issues[parts[1]] = parts[2];
                        icon.Icon = SystemIcons.Warning;
                        if (fresh) icon.ShowBalloonTip(4000, Title, Path.GetFileName(parts[1]) + " — " + parts[2], ToolTipIcon.Warning);
                    } else if (parts.Length == 2 && parts[0] == "resolved") {
                        issues.Remove(parts[1]);
                        if (issues.Count == 0) icon.Icon = SystemIcons.Application;
                    } else if (line.Data == "pair") {
                        try { Process.Start(server + "/settings/connections"); }
                        catch (System.ComponentModel.Win32Exception) { issue = "Open Connections in your browser to add this device."; }
                        string token = Ask("Select Add device and paste your device token", "", true);
                        if (provider != child || stopping || child.HasExited) return;
                        if (token == null) { Stop(); return; }
                        Send(child, token);
                    } else if (line.Data == "refreshed") {
                        if (issue != null && issue.StartsWith("Drive refresh failed.")) {
                            issue = null;
                            status = ConnectedStatus();
                        }
                    } else if (line.Data.StartsWith("Classy Drive connected")) {
                        connected = true;
                        status = ConnectedStatus();
                        settings.SetValue("Origin", server);
                        settings.SetValue("Device", label);
                    }
                });
            };
            child.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs line) {
                if (line.Data != null && !disconnect) ui.BeginInvoke((Action)delegate {
                    if (child == provider && !stopping && (issue == null || !line.Data.StartsWith("Drive refresh failed."))) { issue = line.Data; status = "Needs attention"; }
                });
            };
            try {
                child.BeginOutputReadLine();
                child.BeginErrorReadLine();
            } finally {
                ThreadPool.QueueUserWorkItem(delegate {
                    child.WaitForExit();
                    ui.BeginInvoke((Action)delegate { Finished(child); });
                });
            }
            if (disconnect) Send(child, label);
        } catch (Exception error) {
            startupFailed = true;
            issue = error.Message;
            status = "Unable to start Drive";
            if (provider != null) Stop();
        }
    }

    void Send(Process child, string value) {
        byte[] bytes = System.Text.Encoding.UTF8.GetBytes(value + "\n");
        try {
            Stream pipe = child.StandardInput.BaseStream;
            pipe.Write(bytes, 0, bytes.Length);
            pipe.Flush();
        } catch (IOException) { Stop(); }
          catch (InvalidOperationException) { Stop(); }
    }

    void Stop() {
        if (provider == null) { if (quitting) ExitThread(); return; }
        if (stopping) return;
        stopping = true;
        status = "Stopping…";
        try { provider.StandardInput.BaseStream.Close(); }
        catch (IOException) { }
        catch (InvalidOperationException) { }
    }

    void Finished(Process child) {
        int code = child.ExitCode;
        child.Dispose();
        provider = null;
        connected = false;
        status = startupFailed ? "Unable to start Drive" : code == 0 || stopping ? "Paused" : "Drive stopped";
        if (removing && code == 0) {
            foreach (string key in new [] { "Origin", "Device", "Offline" }) settings.DeleteValue(key, false);
            offline = false;
            issues.Clear();
            icon.Icon = SystemIcons.Application;
            status = "Not connected";
            MessageBox.Show("Revoke the device in Classy settings under Connections.", Title);
        } else if (removing) issue = "Could not disconnect. Close open files and try again.";
        if (quitting) ExitThread();
    }

    protected override void ExitThreadCore() {
        icon.Visible = false;
        icon.Dispose();
        settings.Dispose();
        ui.Dispose();
        base.ExitThreadCore();
    }
}
