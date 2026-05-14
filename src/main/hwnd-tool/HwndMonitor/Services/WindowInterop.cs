using System.Runtime.InteropServices;
using System.Text;

namespace HwndMonitor.Services
{
    public static class WindowInterop
    {
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        public static bool IsWindowValid(IntPtr hwnd)
        {
            return IsWindow(hwnd);
        }

        public static string GetWindowTitle(IntPtr hwnd)
        {
            try
            {
                const int nChars = 256;
                StringBuilder buff = new StringBuilder(nChars);
                if (GetWindowText(hwnd, buff, nChars) > 0)
                {
                    return buff.ToString();
                }
            }
            catch { }
            return string.Empty;
        }

        public static uint GetProcessIdFromWindow(IntPtr hwnd)
        {
            GetWindowThreadProcessId(hwnd, out uint processId);
            return processId;
        }

        public static List<IntPtr> GetWindowsByProcessId(int processId)
        {
            List<IntPtr> windows = new();
            GCHandle gch = GCHandle.Alloc(windows);

            try
            {
                EnumWindows((hWnd, lParam) =>
                {
                    GetWindowThreadProcessId(hWnd, out uint pid);
                    if (pid == processId)
                    {
                        ((List<IntPtr>?)GCHandle.FromIntPtr(lParam).Target)?.Add(hWnd);
                    }
                    return true;
                }, GCHandle.ToIntPtr(gch));
            }
            finally
            {
                gch.Free();
            }

            return windows;
        }
    }
}
