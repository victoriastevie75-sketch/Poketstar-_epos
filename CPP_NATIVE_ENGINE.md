# Poket Star POS — C++ Native Win32 Enterprise Engine

The **Poket Star POS C++ Native Engine** (`src_native/main.cpp` and `src_native/pos_engine.hpp`) is a high-performance, object-oriented desktop application and local hardware server written in modern **C++17 / C++20**. It runs natively on Windows 10, Windows 11, and legacy Windows 7/8/Server without requiring Node.js, Electron, or external runtimes.

---

## Key Features

1. **Modern Object-Oriented Architecture**
   - **`PoketStar::Config`**: Configurable ports, paths, and hardware flags.
   - **`PoketStar::ResourceManager`**: RAII-based Windows PE resource loader extracting embedded HTML and product databases with zero file system dependencies.
   - **`PoketStar::SalesDatabase`**: Mutex-protected thread-safe JSON ledger persistence (`sales_database.json`).
   - **`PoketStar::ThermalPrinterService`**: ESC/POS thermal printer driver with automatic cut commands (`GS V 0`), paper feed, and Windows printer spooling via `Out-Printer`.
   - **`PoketStar::HttpServer`**: High-concurrency WinSock2 microserver using `std::thread` worker dispatch.
   - **`PoketStar::AppLauncher`**: Automatic registry scanner targeting Edge, Chrome, or Brave to spawn dedicated borderless app windows with `--app=...` and `--kiosk-printing`.

2. **Ultra-Low Memory & CPU Footprint**
   - RAM usage: **< 12 MB** (vs 150+ MB for Electron).
   - Startup latency: **< 15 milliseconds** to first paint.
   - Zero-dependency: Statically links against `ws2_32.lib`, `shell32.lib`, and `advapi32.lib`.

3. **Multi-Compiler Compatibility**
   - **Microsoft Visual C++ (MSVC)**: Visual Studio 2017, 2019, 2022 (`cl.exe`).
   - **MinGW-w64**: GCC 9.x through 14.x (`g++`).
   - **LLVM / Clang**: Windows Clang (`clang++`).
   - **CMake**: Cross-platform project file included (`CMakeLists.txt`).

---

## 1-Click Compilation Instructions

### Option 1: Visual Studio (MSVC)
1. Open the **x64 Native Tools Command Prompt for VS 2022** (or VS 2019).
2. Navigate to this directory:
   ```cmd
   cd \path\to\poketstar-pos
   ```
3. Run the automated compiler:
   ```cmd
   compile-cpp.bat
   ```
   *Or compile manually:*
   ```cmd
   rc.exe /fo src_native\resources.res src_native\resources.rc
   cl.exe /std:c++17 /O2 /EHsc /utf-8 src_native\main.cpp src_native\resources.res /Fe:PoketStar-POS-CPP.exe /link ws2_32.lib shell32.lib advapi32.lib
   ```

### Option 2: MinGW-w64 (GCC)
1. Open your Command Prompt or MSYS2 shell with `g++` and `windres` in your `PATH`.
2. Run:
   ```cmd
   compile-cpp.bat
   ```
   *Or compile manually:*
   ```cmd
   windres src_native/resources.rc -O coff -o src_native/resources.o
   g++ -std=c++17 -O2 -s src_native/main.cpp src_native/resources.o -o PoketStar-POS-CPP.exe -lws2_32 -lshell32 -ladvapi32 -static-libgcc -static-libstdc++
   ```

### Option 3: CMake
```cmd
mkdir build && cd build
cmake .. -G "Visual Studio 17 2022" -A x64
cmake --build . --config Release
```

---

## Command-Line Options

```cmd
PoketStar-POS-CPP.exe [options]

  --port <num>       Set HTTP server port (default: 3000)
  --headless         Run in background without opening browser window
  --kiosk            Enable direct kiosk printing without print preview
  --help             Show help and options
```

---

## REST Endpoints Implemented in C++

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/` or `/index.html` | Serves embedded or disk POS single page application |
| `GET` | `/api/products` | Returns 2,131-item catalog from memory or disk |
| `POST` | `/api/products` | Persists inventory catalog |
| `GET` | `/api/sales` | Retrieves historical transactions ledger |
| `POST` | `/api/sales` | Thread-safe append to sales ledger |
| `POST` | `/api/printer/print` | Dispatches ESC/POS data to thermal printer |
| `POST` | `/api/system/sync-exe` | Syncs full POS state to local executable storage |
| `GET` | `/health` | System health check and diagnostic info |
