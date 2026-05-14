using System.ComponentModel;
using System.Runtime.CompilerServices;

namespace HwndMonitor.Models
{
    public class WindowInfo : INotifyPropertyChanged
    {
        private IntPtr _hwnd;
        private string _windowTitle = string.Empty;
        private int _processId;
        private string _processName = string.Empty;
        private string _processPath = string.Empty;
        private bool _isWindowValid;
        private DateTime _lastChecked = DateTime.Now;

        public IntPtr Hwnd
        {
            get => _hwnd;
            set { if (_hwnd != value) { _hwnd = value; OnPropertyChanged(); } }
        }

        public string WindowTitle
        {
            get => _windowTitle;
            set { if (_windowTitle != value) { _windowTitle = value; OnPropertyChanged(); } }
        }

        public int ProcessId
        {
            get => _processId;
            set { if (_processId != value) { _processId = value; OnPropertyChanged(); } }
        }

        public string ProcessName
        {
            get => _processName;
            set { if (_processName != value) { _processName = value; OnPropertyChanged(); } }
        }

        public string ProcessPath
        {
            get => _processPath;
            set { if (_processPath != value) { _processPath = value; OnPropertyChanged(); } }
        }

        public bool IsWindowValid
        {
            get => _isWindowValid;
            set { if (_isWindowValid != value) { _isWindowValid = value; OnPropertyChanged(); } }
        }

        public DateTime LastChecked
        {
            get => _lastChecked;
            set { if (_lastChecked != value) { _lastChecked = value; OnPropertyChanged(); } }
        }

        public event PropertyChangedEventHandler? PropertyChanged;

        protected void OnPropertyChanged([CallerMemberName] string? name = null)
        {
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
        }
    }

    public class ProcessInstance : INotifyPropertyChanged
    {
        private int _processId;
        private string _processName = string.Empty;
        private string _processPath = string.Empty;
        private List<WindowInfo> _windows = new();

        public int ProcessId
        {
            get => _processId;
            set { if (_processId != value) { _processId = value; OnPropertyChanged(); } }
        }

        public string ProcessName
        {
            get => _processName;
            set { if (_processName != value) { _processName = value; OnPropertyChanged(); } }
        }

        public string ProcessPath
        {
            get => _processPath;
            set { if (_processPath != value) { _processPath = value; OnPropertyChanged(); } }
        }

        public List<WindowInfo> Windows
        {
            get => _windows;
            set { if (_windows != value) { _windows = value; OnPropertyChanged(); } }
        }

        public event PropertyChangedEventHandler? PropertyChanged;

        protected void OnPropertyChanged([CallerMemberName] string? name = null)
        {
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
        }
    }
}
