cmake_minimum_required(VERSION 3.15)
project(PoketStarPOS_CPP VERSION 3.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(MSVC)
    add_compile_options(/W4 /O2 /permissive- /utf-8)
    add_link_options(/SUBSYSTEM:CONSOLE)
else()
    add_compile_options(-Wall -Wextra -O2 -s)
endif()

# Embedded Win32 Resources
set(RESOURCE_FILES resources.rc)

# Target executable
add_executable(PoketStar-POS-CPP main.cpp ${RESOURCE_FILES})

# Link Required Windows Libraries
target_link_libraries(PoketStar-POS-CPP PRIVATE ws2_32 shell32 advapi32)

# Set Output Name
set_target_properties(PoketStar-POS-CPP PROPERTIES
    OUTPUT_NAME "PoketStar-POS-CPP"
    WIN32_EXECUTABLE FALSE
)
