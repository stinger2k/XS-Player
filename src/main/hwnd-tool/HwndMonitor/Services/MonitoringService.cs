using HwndMonitor.Models;
using System.Diagnostics;

namespace HwndMonitor.Services
{
    public class MonitoringService
    {
        private System.Threading.Timer? _monitoringTimer;
        private IntPtr _currentHwnd;
        private int _currentProcessId;
        private string _currentProcessName = string.Empty;

        public event EventHandler<WindowInfo>? WindowStatusChanged;
        public event EventHandler<List<ProcessInstance>>? ProcessesUpdated;

        public void StartMonitoring(IntPtr hwnd, int intervalMs = 1000)
        {
            _currentHwnd = hwnd;
            _monitoringTimer?.Dispose();

            // Initial window info retrieval
            UpdateWindowInfo();

            _monitoringTimer = new System.Threading.Timer(
                _ => UpdateWindowInfo(),
                null,
                intervalMs,
                intervalMs);
        }

        public void StartMonitoringByProcessName(string processName, int intervalMs = 1000)
        {
            _currentProcessName = processName;
            _currentHwnd = IntPtr.Zero;
            _monitoringTimer?.Dispose();

            UpdateProcessInfo();

            _monitoringTimer = new System.Threading.Timer(
                _ => UpdateProcessInfo(),
                null,
                intervalMs,
                intervalMs);
        }

        public void StopMonitoring()
        {
            _monitoringTimer?.Dispose();
            _monitoringTimer = null;
        }

        private void UpdateWindowInfo()
        {
            try
            {
                bool isValid = WindowInterop.IsWindowValid(_currentHwnd);
                uint processId = WindowInterop.GetProcessIdFromWindow(_currentHwnd);
                string title = WindowInterop.GetWindowTitle(_currentHwnd);

                var windowInfo = new WindowInfo
                {
                    Hwnd = _currentHwnd,
                    WindowTitle = title,
                    ProcessId = (int)processId,
                    IsWindowValid = isValid,
                    LastChecked = DateTime.Now
                };

                // Get process information
                if (isValid && processId > 0)
                {
                    try
                    {
                        Process? process = Process.GetProcessById((int)processId);
                        windowInfo.ProcessName = process.ProcessName;
                        windowInfo.ProcessPath = GetProcessPath(process);
                        _currentProcessId = (int)processId;
                    }
                    catch { }
                }

                WindowStatusChanged?.Invoke(this, windowInfo);

                // Update all instances of this process
                if (_currentProcessId > 0)
                {
                    UpdateAllProcessInstances();
                }
            }
            catch (Exception ex)
            {
                Debug.WriteLine($"Error updating window info: {ex.Message}");
            }
        }

        private void UpdateProcessInfo()
        {
            try
            {
                UpdateAllProcessInstances();
            }
            catch (Exception ex)
            {
                Debug.WriteLine($"Error updating process info: {ex.Message}");
            }
        }

        private void UpdateAllProcessInstances()
        {
            List<ProcessInstance> instances = new();

            try
            {
                Process[] processes = Process.GetProcessesByName(_currentProcessName);

                foreach (var process in processes)
                {
                    var instance = new ProcessInstance
                    {
                        ProcessId = process.Id,
                        ProcessName = process.ProcessName,
                        ProcessPath = GetProcessPath(process)
                    };

                    var windows = WindowInterop.GetWindowsByProcessId(process.Id);
                    foreach (var hwnd in windows)
                    {
                        instance.Windows.Add(new WindowInfo
                        {
                            Hwnd = hwnd,
                            WindowTitle = WindowInterop.GetWindowTitle(hwnd),
                            ProcessId = process.Id,
                            ProcessName = process.ProcessName,
                            ProcessPath = GetProcessPath(process),
                            IsWindowValid = true,
                            LastChecked = DateTime.Now
                        });
                    }

                    instances.Add(instance);
                }

                ProcessesUpdated?.Invoke(this, instances);
            }
            catch (Exception ex)
            {
                Debug.WriteLine($"Error updating process instances: {ex.Message}");
            }
        }

        private static string GetProcessPath(Process process)
        {
            try
            {
                return process.MainModule?.FileName ?? "N/A";
            }
            catch
            {
                return "N/A";
            }
        }
    }
}
