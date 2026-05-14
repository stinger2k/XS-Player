# HWND Monitor - Copilot Instructions

## Project Overview

HWND Window Monitor ist eine C# WPF-Anwendung zur Überwachung von Windows-Fensterhandles und Prozessinstanzen.

## Key Technologies

- Language: C#
- Framework: .NET 8.0 with WPF
- Windows APIs: P/Invoke (user32.dll)
- Architecture: MVVM Pattern
- Data Binding: WPF DataBinding with ObservableCollections

## Project Structure

- **Models/**: Data models for window and process information
- **Services/**: Windows interop and monitoring logic
- **ViewModels/**: MVVM view models for UI logic
- **App.xaml/xaml.cs**: WPF application entry point
- **MainWindow.xaml/xaml.cs**: Main UI with converters

## Build & Run

```bash
dotnet restore
dotnet build
dotnet run
```

## Features to Maintain

1. HWND monitoring with validation
2. Process enumeration and window enumeration
3. Real-time status updates
4. Configurable monitoring intervals
5. Windows P/Invoke for native APIs

## Common Tasks

### Adding new monitoring features
- Extend `MonitoringService` class
- Add new events for different monitoring scenarios
- Update `MainWindowViewModel` to handle new events

### Improving UI
- Edit `MainWindow.xaml` for layout changes
- Update converters in `MainWindow.xaml.cs`
- Follow WPF best practices and data binding

### Extending Windows API support
- Add new P/Invoke declarations in `WindowInterop` class
- Create wrapper methods for new Windows APIs
- Document the purpose of each P/Invoke call

## Notes

- All P/Invoke calls use SetLastError = true for error handling
- Monitor Timer uses 1000ms default interval (adjustable from UI)
- Process information retrieval handles AccessDenied exceptions gracefully
