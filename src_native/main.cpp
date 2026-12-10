/**
 * Poket Star POS — Modern C++ Standalone Desktop Terminal & Hardware Server
 * C++17 / C++20 Win32 Native Application with Embedded Winsock2 Microserver
 * 
 * Compiles to a 100% standalone Windows PE executable with zero external runtime dependencies.
 * Supports Microsoft Visual C++ (MSVC cl.exe), MinGW-w64 (g++), and Clang (clang++).
 */

#include "pos_engine.hpp"

#include <iostream>
#include <iomanip>
#include <conio.h>

static std::atomic<bool> g_keepRunning{true};

static BOOL WINAPI ConsoleCtrlHandler(DWORD ctrlType) {
    switch (ctrlType) {
        case CTRL_C_EVENT:
        case CTRL_BREAK_EVENT:
        case CTRL_CLOSE_EVENT:
        case CTRL_LOGOFF_EVENT:
        case CTRL_SHUTDOWN_EVENT:
            g_keepRunning = false;
            return TRUE;
        default:
            return FALSE;
    }
}

int main(int argc, char* argv[]) {
    SetConsoleCtrlHandler(ConsoleCtrlHandler, TRUE);

    // Initialize Console Title & Encoding
    SetConsoleTitleA("Poket Star POS — C++ Native Terminal & Server v3.0");
    SetConsoleOutputCP(CP_UTF8);

    PoketStar::Config config;
    config.exeDir = PoketStar::ResourceManager::GetExecutableDirectory();
    config.port = 3000;
    config.headless = false;

    // Parse Command-Line Arguments
    for (int i = 1; i < argc; ++i) {
        std::string arg = argv[i];
        if (arg == "--port" && i + 1 < argc) {
            config.port = std::atoi(argv[++i]);
        } else if (arg == "--headless" || arg == "-h") {
            config.headless = true;
        } else if (arg == "--kiosk" || arg == "-k") {
            config.kioskPrinting = true;
        } else if (arg == "--help") {
            std::cout << "Poket Star POS — C++ Native Desktop Terminal\n"
                      << "Usage: PoketStar-POS-CPP.exe [options]\n\n"
                      << "Options:\n"
                      << "  --port <num>       Set HTTP server port (default: 3000)\n"
                      << "  --headless         Run background service without opening browser UI\n"
                      << "  --kiosk            Enable direct kiosk printing\n"
                      << "  --help             Display this help message\n";
            return 0;
        }
    }

    HANDLE hConsole = GetStdHandle(STD_OUTPUT_HANDLE);
    SetConsoleTextAttribute(hConsole, FOREGROUND_GREEN | FOREGROUND_INTENSITY);

    std::cout << "========================================================================\n"
              << "   POKET STAR POS — C++ NATIVE ENTERPRISE TERMINAL (WIN32 / C++20)\n"
              << "========================================================================\n";
    
    SetConsoleTextAttribute(hConsole, FOREGROUND_RED | FOREGROUND_GREEN | FOREGROUND_BLUE);

    std::cout << "[INFO] Native Directory : " << config.exeDir << "\n"
              << "[INFO] Target Host     : 127.0.0.1:" << config.port << "\n"
              << "[INFO] Kiosk Printing  : " << (config.kioskPrinting ? "Active (Direct Hardware Dispatch)" : "Standard") << "\n"
              << "[INFO] Architecture    : Win32 Multi-Threaded Native C++ Engine\n\n";

    // Start HTTP & Thermal Hardware Server
    PoketStar::HttpServer server(config);
    if (!server.Start()) {
        SetConsoleTextAttribute(hConsole, FOREGROUND_RED | FOREGROUND_INTENSITY);
        std::cerr << "[ERROR] Could not bind to port " << config.port << ". Address may be in use.\n";
        SetConsoleTextAttribute(hConsole, FOREGROUND_RED | FOREGROUND_GREEN | FOREGROUND_BLUE);
        std::cout << "Press any key to exit...";
        _getch();
        return 1;
    }

    SetConsoleTextAttribute(hConsole, FOREGROUND_GREEN | FOREGROUND_INTENSITY);
    std::cout << "[SUCCESS] POS Engine online at http://127.0.0.1:" << config.port << "\n";
    SetConsoleTextAttribute(hConsole, FOREGROUND_RED | FOREGROUND_GREEN | FOREGROUND_BLUE);

    // Launch Dedicated Standalone Application Window
    if (!config.headless) {
        std::cout << "[STEP] Launching dedicated POS terminal application window...\n";
        PoketStar::AppLauncher::Launch(config.port);
    } else {
        std::cout << "[INFO] Running in headless mode (background daemon).\n";
    }

    std::cout << "\n[CONTROLS] Press 'Q' or Ctrl+C to stop server.\n";

    // Interactive Loop
    while (g_keepRunning) {
        if (_kbhit()) {
            int ch = _getch();
            if (ch == 'q' || ch == 'Q') {
                std::cout << "\n[SHUTDOWN] Stop requested by user. Cleaning up...\n";
                break;
            } else if (ch == 'o' || ch == 'O') {
                std::cout << "[ACTION] Re-opening POS terminal window...\n";
                PoketStar::AppLauncher::Launch(config.port);
            }
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }

    server.Stop();
    std::cout << "[OK] Poket Star POS Engine stopped cleanly.\n";
    return 0;
}
