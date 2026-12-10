@echo off
setlocal enabledelayedexpansion
title Poket Star POS - Compile C++ Native Engine

echo ======================================================================
echo    POKET STAR POS - C++ NATIVE ENGINE COMPILER (WIN32 / C++20)
echo ======================================================================
echo.

rem Check for Visual Studio MSVC cl.exe
where cl.exe >nul 2>&1
if %ERRORLEVEL% EQU 0 (
    echo [DETECTED] Microsoft Visual C++ Compiler (MSVC cl.exe)
    echo [STEP] Compiling resource file...
    rc.exe /nologo /fo src_native\resources.res src_native\resources.rc
    echo [STEP] Building PoketStar-POS-CPP.exe with MSVC...
    cl.exe /nologo /std:c++17 /O2 /EHsc /utf-8 src_native\main.cpp src_native\resources.res /Fe:PoketStar-POS-CPP.exe /link ws2_32.lib shell32.lib advapi32.lib
    if %ERRORLEVEL% EQU 0 (
        echo.
        echo [SUCCESS] Created PoketStar-POS-CPP.exe successfully!
        goto DONE
    )
)

rem Check for MinGW g++
where g++ >nul 2>&1
if %ERRORLEVEL% EQU 0 (
    echo [DETECTED] MinGW C++ Compiler (g++)
    echo [STEP] Compiling resources with windres...
    windres.exe src_native\resources.rc -O coff -o src_native\resources.o
    echo [STEP] Building PoketStar-POS-CPP.exe with g++...
    g++.exe -std=c++17 -O2 -s src_native\main.cpp src_native\resources.o -o PoketStar-POS-CPP.exe -lws2_32 -lshell32 -ladvapi32 -static-libgcc -static-libstdc++
    if %ERRORLEVEL% EQU 0 (
        echo.
        echo [SUCCESS] Created PoketStar-POS-CPP.exe successfully!
        goto DONE
    )
)

rem Check for Clang++
where clang++ >nul 2>&1
if %ERRORLEVEL% EQU 0 (
    echo [DETECTED] LLVM Clang++ Compiler
    clang++.exe -std=c++17 -O2 src_native\main.cpp -o PoketStar-POS-CPP.exe -lws2_32 -lshell32 -ladvapi32
    if %ERRORLEVEL% EQU 0 (
        echo.
        echo [SUCCESS] Created PoketStar-POS-CPP.exe successfully!
        goto DONE
    )
)

echo [NOTICE] No C++ compiler found in current PATH.
echo To compile on Windows:
echo   1. Install "Build Tools for Visual Studio" or MinGW-w64 (winlibs / msys2).
echo   2. Open "x64 Native Tools Command Prompt for VS 2022" (or MSYS2 MinGW 64-bit).
echo   3. Run this batch script: compile-cpp.bat
echo.

:DONE
pause
