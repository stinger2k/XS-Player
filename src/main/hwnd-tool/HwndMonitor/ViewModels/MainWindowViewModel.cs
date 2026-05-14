using HwndMonitor.Models;
using HwndMonitor.Services;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.CompilerServices;
using System.Windows;
using System.Windows.Input;

namespace HwndMonitor.ViewModels
{
    public class RelayCommand : ICommand
    {
        private readonly Action<object?> _execute;
        private readonly Predicate<object?>? _canExecute;

        public RelayCommand(Action<object?> execute, Predicate<object?>? canExecute = null)
        {
            _execute = execute;
            _canExecute = canExecute;
        }

        public event EventHandler? CanExecuteChanged
        {
            add { CommandManager.RequerySuggested += value; }
            remove { CommandManager.RequerySuggested -= value; }
        }

        public bool CanExecute(object? parameter) => _canExecute?.Invoke(parameter) ?? true;

        public void Execute(object? parameter) => _execute(parameter);
    }

    public class MainWindowViewModel : INotifyPropertyChanged
    {
        private readonly MonitoringService _monitoringService;
        private string _hWndInput = string.Empty;
        private string _executableInput = string.Empty;
        private WindowInfo? _currentWindowInfo;
        private ObservableCollection<ProcessInstance> _processInstances = new();
        private bool _isMonitoring;
        private string _statusMessage = "Ready";
        private int _monitoringInterval = 1000;

        public string HWndInput
        {
            get => _hWndInput;
            set { if (_hWndInput != value) { _hWndInput = value; OnPropertyChanged(); } }
        }

        public string ExecutableInput
        {
            get => _executableInput;
            set { if (_executableInput != value) { _executableInput = value; OnPropertyChanged(); } }
        }

        public WindowInfo? CurrentWindowInfo
        {
            get => _currentWindowInfo;
            set { if (_currentWindowInfo != value) { _currentWindowInfo = value; OnPropertyChanged(); } }
        }

        public ObservableCollection<ProcessInstance> ProcessInstances
        {
            get => _processInstances;
            set { if (_processInstances != value) { _processInstances = value; OnPropertyChanged(); } }
        }

        public bool IsMonitoring
        {
            get => _isMonitoring;
            set { if (_isMonitoring != value) { _isMonitoring = value; OnPropertyChanged(); } }
        }

        public string StatusMessage
        {
            get => _statusMessage;
            set { if (_statusMessage != value) { _statusMessage = value; OnPropertyChanged(); } }
        }

        public int MonitoringInterval
        {
            get => _monitoringInterval;
            set { if (_monitoringInterval != value) { _monitoringInterval = value; OnPropertyChanged(); } }
        }

        public ICommand StartMonitoringByHwndCommand { get; }
        public ICommand StartMonitoringByExecutableCommand { get; }
        public ICommand StopMonitoringCommand { get; }
        public ICommand ClearCommand { get; }

        public MainWindowViewModel()
        {
            _monitoringService = new MonitoringService();
            _monitoringService.WindowStatusChanged += MonitoringService_WindowStatusChanged;
            _monitoringService.ProcessesUpdated += MonitoringService_ProcessesUpdated;

            StartMonitoringByHwndCommand = new RelayCommand(_ => StartMonitoringByHwnd(), _ => !IsMonitoring && !string.IsNullOrWhiteSpace(HWndInput));
            StartMonitoringByExecutableCommand = new RelayCommand(_ => StartMonitoringByExecutable(), _ => !IsMonitoring && !string.IsNullOrWhiteSpace(ExecutableInput));
            StopMonitoringCommand = new RelayCommand(_ => StopMonitoring(), _ => IsMonitoring);
            ClearCommand = new RelayCommand(_ => Clear());
        }

        private void StartMonitoringByHwnd()
        {
            try
            {
                if (!int.TryParse(HWndInput.Trim(), System.Globalization.NumberStyles.HexNumber, null, out int hwndValue))
                {
                    StatusMessage = "Invalid HWND format. Use hexadecimal format (e.g., 0x12AB34).";
                    return;
                }

                IntPtr hwnd = new IntPtr(hwndValue);
                _monitoringService.StartMonitoring(hwnd, MonitoringInterval);
                IsMonitoring = true;
                StatusMessage = $"Monitoring HWND 0x{hwndValue:X8}...";
            }
            catch (Exception ex)
            {
                StatusMessage = $"Error: {ex.Message}";
            }
        }

        private void StartMonitoringByExecutable()
        {
            try
            {
                string processName = Path.GetFileNameWithoutExtension(ExecutableInput).ToLower();
                _monitoringService.StartMonitoringByProcessName(processName, MonitoringInterval);
                IsMonitoring = true;
                StatusMessage = $"Monitoring process '{processName}'...";
            }
            catch (Exception ex)
            {
                StatusMessage = $"Error: {ex.Message}";
            }
        }

        private void StopMonitoring()
        {
            _monitoringService.StopMonitoring();
            IsMonitoring = false;
            StatusMessage = "Monitoring stopped.";
        }

        private void Clear()
        {
            StopMonitoring();
            HWndInput = string.Empty;
            ExecutableInput = string.Empty;
            CurrentWindowInfo = null;
            ProcessInstances.Clear();
            StatusMessage = "Cleared.";
        }

        private void MonitoringService_WindowStatusChanged(object? sender, WindowInfo e)
        {
            CurrentWindowInfo = e;
            StatusMessage = $"Last update: {e.LastChecked:HH:mm:ss.fff} - Window valid: {e.IsWindowValid}";
        }

        private void MonitoringService_ProcessesUpdated(object? sender, List<ProcessInstance> e)
        {
            Application.Current?.Dispatcher.Invoke(() =>
            {
                ProcessInstances.Clear();
                foreach (var instance in e)
                {
                    ProcessInstances.Add(instance);
                }
                StatusMessage = $"Found {e.Count} instance(s) - Updated: {DateTime.Now:HH:mm:ss.fff}";
            });
        }

        public event PropertyChangedEventHandler? PropertyChanged;

        protected void OnPropertyChanged([CallerMemberName] string? name = null)
        {
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
        }
    }
}
