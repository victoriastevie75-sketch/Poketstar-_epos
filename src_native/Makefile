# Poket Star POS — C++ Native Win32 Makefile (MinGW-w64 / Clang)

CXX ?= x86_64-w64-mingw32-g++
WINDRES ?= x86_64-w64-mingw32-windres
CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra -s
LDFLAGS ?= -lws2_32 -lshell32 -ladvapi32 -static-libgcc -static-libstdc++

TARGET = ../PoketStar-POS-CPP.exe
RESOURCES = resources.o

all: $(TARGET)

$(RESOURCES): resources.rc
	$(WINDRES) resources.rc -O coff -o $(RESOURCES)

$(TARGET): main.cpp pos_engine.hpp $(RESOURCES)
	$(CXX) $(CXXFLAGS) main.cpp $(RESOURCES) -o $(TARGET) $(LDFLAGS)
	@echo "[SUCCESS] Built $(TARGET)"

clean:
	rm -f $(RESOURCES) $(TARGET)

.PHONY: all clean
