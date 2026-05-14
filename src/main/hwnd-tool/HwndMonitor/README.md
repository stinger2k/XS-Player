# HWND Window Monitor

Eine C# WPF-Anwendung zur Überwachung von Windows-Fensterhandles (HWND) und Prozessinstanzen.

## Features

- **HWND-Überwachung**: Überwachen Sie ein spezifisches Fensterhandle in einer Schleife
- **Prozessüberwachung**: Überwachen Sie alle Instanzen eines ausführbaren Prozesses
- **Window-Enumeration**: Zeigen Sie alle Fenster (HWND) eines Prozesses an
- **Prozess-Informationen**: Zeigen Sie Prozess-ID, Name und Dateipfad an
- **Live-Status**: Echtzeitanzeige von Fenster- und Prozessdetails
- **Konfigurierbare Überwachungsintervalle**: Passen Sie das Abfrageintervall an

## Anforderungen

- .NET 8.0 oder höher
- Windows 10 oder höher
- Visual Studio 2022 (zum Entwickeln) oder .NET Runtime (zum Ausführen)

## Installation

```bash
cd HwndMonitor
dotnet restore
dotnet build
```

## Ausführen

```bash
dotnet run
```

## Verwendung

### HWND überwachen

1. Geben Sie das Fensterhandle im Hexadezimalformat ein (z. B. `0x12AB34`)
2. Klicken Sie auf "Monitor"
3. Das Programm prüft regelmäßig, ob das Fenster noch existiert

### Prozess überwachen

1. Geben Sie die ausführbare Datei ein (z. B. `notepad.exe` oder den vollständigen Pfad)
2. Klicken Sie auf "Monitor"
3. Alle Instanzen des Prozesses und deren Fenster werden aufgelistet

### Monitoringintervall

Ändern Sie das Intervall in Millisekunden (Standard: 1000ms). Das Programm aktualisiert die Informationen in diesem Rhythmus.

## Technologie-Stack

- **Framework**: .NET 8.0
- **UI**: WPF (Windows Presentation Foundation)
- **APIs**: Windows P/Invoke (user32.dll)

## Architektur

```
HwndMonitor/
├── Models/
│   └── WindowInfo.cs          # Datenmodelle für Fenster und Prozesse
├── Services/
│   ├── WindowInterop.cs       # Windows P/Invoke Aufrufe
│   └── MonitoringService.cs   # Überwachungslogik
├── ViewModels/
│   └── MainWindowViewModel.cs # MVVM ViewModel
├── App.xaml                   # WPF-Anwendung
├── MainWindow.xaml            # Hauptfenster UI
└── MainWindow.xaml.cs         # Code-Behind
```

## Klassen-Übersicht

### Models

- **WindowInfo**: Enthält Informationen über ein Fenster (HWND, Titel, PID, etc.)
- **ProcessInstance**: Enthält Informationen über einen Prozess und seine Fenster

### Services

- **WindowInterop**: P/Invoke-Wrappers für Windows-APIs (IsWindow, GetWindowText, GetWindowThreadProcessId, EnumWindows)
- **MonitoringService**: Verwaltet die regelmäßige Überwachung und triggert Events bei Änderungen

### ViewModels

- **MainWindowViewModel**: Verwaltet die UI-Logik und Datenbindung

## License

MIT License
