#ifndef POKETSTAR_POS_ENGINE_HPP
#define POKETSTAR_POS_ENGINE_HPP

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winsock2.h>
#include <ws2tcpip.h>
#include <shellapi.h>

#include <string>
#include <vector>
#include <map>
#include <memory>
#include <thread>
#include <mutex>
#include <atomic>
#include <sstream>
#include <fstream>
#include <iostream>
#include <chrono>
#include <algorithm>
#include <cstdint>

#define IDR_INDEX_HTML 101
#define IDR_PRODUCTS_JSON 102

namespace PoketStar {

// ============================================================================
// Global Configuration
// ============================================================================
struct Config {
    int port = 3000;
    std::string exeDir;
    bool headless = false;
    bool kioskPrinting = true;
    std::string defaultPrinter;
};

// ============================================================================
// Win32 Embedded Resource & File Manager (RAII)
// ============================================================================
class ResourceManager {
public:
    static std::string GetExecutableDirectory() {
        char path[MAX_PATH] = {0};
        DWORD len = GetModuleFileNameA(NULL, path, MAX_PATH);
        if (len > 0) {
            for (int i = static_cast<int>(len) - 1; i >= 0; i--) {
                if (path[i] == '\\' || path[i] == '/') {
                    path[i] = '\0';
                    break;
                }
            }
            return std::string(path);
        }
        return ".";
    }

    static bool FileExists(const std::string& path) {
        DWORD attr = GetFileAttributesA(path.c_str());
        return (attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY));
    }

    static bool ReadFile(const std::string& fullPath, std::string& outContent) {
        std::ifstream file(fullPath, std::ios::binary);
        if (!file.is_open()) return false;
        std::ostringstream ss;
        ss << file.rdbuf();
        outContent = ss.str();
        return true;
    }

    static bool WriteFile(const std::string& fullPath, const std::string& content) {
        std::ofstream file(fullPath, std::ios::binary | std::ios::trunc);
        if (!file.is_open()) return false;
        file.write(content.data(), content.size());
        return true;
    }

    static bool LoadResource(int resId, const char*& outData, DWORD& outSize) {
        HRSRC hRes = FindResourceA(NULL, MAKEINTRESOURCEA(resId), reinterpret_cast<LPCSTR>(RT_RCDATA));
        if (!hRes) return false;
        DWORD size = SizeofResource(NULL, hRes);
        HGLOBAL hData = LoadResource(NULL, hRes);
        if (!hData) return false;
        const char* ptr = static_cast<const char*>(LockResource(hData));
        if (!ptr || size == 0) return false;
        outData = ptr;
        outSize = size;
        return true;
    }
};

// ============================================================================
// Thread-Safe Sales Database Ledger
// ============================================================================
class SalesDatabase {
private:
    std::string m_dbPath;
    std::mutex m_mutex;

public:
    explicit SalesDatabase(std::string dbPath) : m_dbPath(std::move(dbPath)) {}

    bool AppendSale(const std::string& saleJson) {
        if (saleJson.empty()) return false;
        std::lock_guard<std::mutex> lock(m_mutex);

        std::string existing;
        if (!ResourceManager::FileExists(m_dbPath) || !ResourceManager::ReadFile(m_dbPath, existing) || existing.size() <= 2) {
            std::string initial = "[\n  " + saleJson + "\n]\n";
            return ResourceManager::WriteFile(m_dbPath, initial);
        }

        // Search backward for closing bracket ']'
        auto pos = existing.rfind(']');
        if (pos != std::string::npos && pos > 0) {
            std::string updated = existing.substr(0, pos);
            // Ensure trailing comma if not the very start
            while (!updated.empty() && (updated.back() == ' ' || updated.back() == '\r' || updated.back() == '\n')) {
                updated.pop_back();
            }
            if (!updated.empty() && updated.back() != '[') {
                updated += ",\n  " + saleJson + "\n]\n";
            } else {
                updated += "\n  " + saleJson + "\n]\n";
            }
            return ResourceManager::WriteFile(m_dbPath, updated);
        }

        std::string fallback = existing + "\n" + saleJson + "\n";
        return ResourceManager::WriteFile(m_dbPath, fallback);
    }

    std::string ReadAllSales() {
        std::lock_guard<std::mutex> lock(m_mutex);
        std::string content;
        if (ResourceManager::FileExists(m_dbPath) && ResourceManager::ReadFile(m_dbPath, content)) {
            return content;
        }
        return "[]";
    }
};

// ============================================================================
// Thermal Printer Spooler & Hardware Service
// ============================================================================
class ThermalPrinterService {
public:
    static std::string TextToEscPos(const std::string& text) {
        std::string buffer;
        buffer.reserve(text.size() + 16);
        // ESC @ (Initialize printer)
        buffer.push_back('\x1b');
        buffer.push_back('@');
        // Body text
        buffer.append(text);
        buffer.push_back('\n');
        // Feed 3 lines and cut (GS V 0)
        buffer.push_back('\x0a');
        buffer.push_back('\x1b');
        buffer.push_back('d');
        buffer.push_back('\x03');
        buffer.push_back('\x1d');
        buffer.push_back('V');
        buffer.push_back('\x00');
        return buffer;
    }

    static std::string ExtractJsonString(const std::string& json, const std::string& key) {
        std::string pattern = "\"" + key + "\"";
        size_t pos = json.find(pattern);
        if (pos == std::string::npos) return "";
        pos = json.find(':', pos + pattern.size());
        if (pos == std::string::npos) return "";
        pos++;
        while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t' || json[pos] == '\r' || json[pos] == '\n')) pos++;
        if (pos >= json.size() || json[pos] != '"') return "";
        pos++;
        std::string out;
        while (pos < json.size()) {
            char c = json[pos++];
            if (c == '\\' && pos < json.size()) {
                char esc = json[pos++];
                if (esc == 'n') out.push_back('\n');
                else if (esc == 'r') out.push_back('\r');
                else if (esc == 't') out.push_back('\t');
                else if (esc == '"') out.push_back('"');
                else if (esc == '\\') out.push_back('\\');
                else if (esc == '/') out.push_back('/');
                else out.push_back(esc);
            } else if (c == '"') {
                break;
            } else {
                out.push_back(c);
            }
        }
        return out;
    }

    static std::string SanitizePrinterName(const std::string& name) {
        std::string clean;
        for (char c : name) {
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                c == ' ' || c == '-' || c == '_' || c == '.' || c == '#' || c == '(' || c == ')') {
                clean.push_back(c);
                if (clean.size() >= 100) break;
            }
        }
        return clean;
    }

    static std::string QueryWindowsPrintersJson() {
        SECURITY_ATTRIBUTES sa = { sizeof(sa), NULL, TRUE };
        HANDLE hRead = NULL, hWrite = NULL;
        if (!CreatePipe(&hRead, &hWrite, &sa, 0)) return "[]";
        SetHandleInformation(hRead, HANDLE_FLAG_INHERIT, 0);

        std::string psCommand =
            "powershell.exe -WindowStyle Hidden -NoProfile -NonInteractive -Command "
            "\"Get-CimInstance Win32_Printer | Select-Object @{n='name';e={$_.Name}},@{n='isDefault';e={$_.Default}},@{n='driver';e={$_.DriverName}},@{n='port';e={$_.PortName}} | ConvertTo-Json -Compress\"";
        STARTUPINFOA si = { sizeof(si) };
        si.dwFlags = STARTF_USESHOWWINDOW | STARTF_USESTDHANDLES;
        si.wShowWindow = SW_HIDE;
        si.hStdOutput = hWrite;
        si.hStdError = hWrite;
        PROCESS_INFORMATION pi = { 0 };
        std::vector<char> cmdBuf(psCommand.begin(), psCommand.end());
        cmdBuf.push_back('\0');

        std::string result;
        if (CreateProcessA(NULL, cmdBuf.data(), NULL, NULL, TRUE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
            CloseHandle(hWrite);
            hWrite = NULL;
            char buf[4096];
            DWORD readBytes = 0;
            while (ReadFile(hRead, buf, sizeof(buf) - 1, &readBytes, NULL) && readBytes > 0) {
                buf[readBytes] = '\0';
                result.append(buf, readBytes);
            }
            WaitForSingleObject(pi.hProcess, 4000);
            CloseHandle(pi.hProcess);
            CloseHandle(pi.hThread);
        }
        if (hWrite) CloseHandle(hWrite);
        if (hRead) CloseHandle(hRead);

        while (!result.empty() && (result.back() == '\r' || result.back() == '\n' || result.back() == ' ')) result.pop_back();
        if (result.empty()) return "[]";
        if (result.front() == '{') return "[" + result + "]";
        if (result.front() == '[') return result;
        return "[]";
    }

    static bool SpoolToWindowsPrinter(const std::string& text, const std::string& printerName, const std::string& tempDir) {
        std::string recDir = tempDir + "\\receipts";
        CreateDirectoryA(recDir.c_str(), NULL);
        std::string tempFile = recDir + "\\latest_receipt.txt";
        std::string binFile = recDir + "\\latest_receipt.bin";
        if (!ResourceManager::WriteFile(tempFile, text)) {
            return false;
        }
        ResourceManager::WriteFile(binFile, TextToEscPos(text));

        std::string safePrinter = SanitizePrinterName(printerName);
        std::string psCommand;
        if (!safePrinter.empty()) {
            psCommand = "powershell.exe -WindowStyle Hidden -NoProfile -NonInteractive -Command \""
                        "$ErrorActionPreference = 'SilentlyContinue'; "
                        "Get-Content -Raw -LiteralPath '" + tempFile + "' | Out-Printer -Name '" + safePrinter + "'\"";
        } else {
            psCommand = "powershell.exe -WindowStyle Hidden -NoProfile -NonInteractive -Command \""
                        "$ErrorActionPreference = 'SilentlyContinue'; "
                        "$printers = Get-CimInstance Win32_Printer; "
                        "$real = $printers | Where-Object { $_.Name -notmatch 'OneNote|Fax' }; "
                        "$def = $real | Where-Object { $_.Default -eq $true } | Select-Object -First 1; "
                        "if ($def) { Get-Content -Raw -LiteralPath '" + tempFile + "' | Out-Printer -Name $def.Name } "
                        "else { "
                        "$thermal = $real | Where-Object { $_.Name -match 'POS|Thermal|Receipt|EPSON|XP-|RP|58|80|Star|Bixolon|Citizen' } | Select-Object -First 1; "
                        "if ($thermal) { Get-Content -Raw -LiteralPath '" + tempFile + "' | Out-Printer -Name $thermal.Name } "
                        "else { Get-Content -Raw -LiteralPath '" + tempFile + "' | Out-Printer } }\"";
        }

        STARTUPINFOA si = { sizeof(si) };
        si.dwFlags = STARTF_USESHOWWINDOW;
        si.wShowWindow = SW_HIDE;
        PROCESS_INFORMATION pi = { 0 };

        std::vector<char> cmdBuf(psCommand.begin(), psCommand.end());
        cmdBuf.push_back('\0');

        if (CreateProcessA(NULL, cmdBuf.data(), NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
            WaitForSingleObject(pi.hProcess, 4000);
            CloseHandle(pi.hProcess);
            CloseHandle(pi.hThread);
            return true;
        }
        return false;
    }
};

// ============================================================================
// Standalone User Registry & Credential Verification Service
// ============================================================================
class UserAuthService {
private:
    std::string m_usersPath;
    std::mutex m_mutex;

    static std::string ToLowerTrimmed(const std::string& s) {
        size_t start = 0;
        while (start < s.size() && (s[start] == ' ' || s[start] == '\t' || s[start] == '\r' || s[start] == '\n')) start++;
        size_t end = s.size();
        while (end > start && (s[end - 1] == ' ' || s[end - 1] == '\t' || s[end - 1] == '\r' || s[end - 1] == '\n')) end--;
        std::string out = s.substr(start, end - start);
        std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        return out;
    }

    static std::string Trimmed(const std::string& s) {
        size_t start = 0;
        while (start < s.size() && (s[start] == ' ' || s[start] == '\t' || s[start] == '\r' || s[start] == '\n')) start++;
        size_t end = s.size();
        while (end > start && (s[end - 1] == ' ' || s[end - 1] == '\t' || s[end - 1] == '\r' || s[end - 1] == '\n')) end--;
        return s.substr(start, end - start);
    }

    static std::string JsonEscape(const std::string& s) {
        std::string out;
        out.reserve(s.size() + 8);
        for (char c : s) {
            if (c == '"') out += "\\\"";
            else if (c == '\\') out += "\\\\";
            else if (c == '\n') out += "\\n";
            else if (c == '\r') out += "\\r";
            else if (c == '\t') out += "\\t";
            else out.push_back(c);
        }
        return out;
    }

    static std::vector<std::string> SplitJsonObjects(const std::string& jsonArray) {
        std::vector<std::string> objs;
        bool inStr = false;
        bool esc = false;
        int depth = 0;
        size_t objStart = std::string::npos;

        for (size_t i = 0; i < jsonArray.size(); ++i) {
            char c = jsonArray[i];
            if (esc) {
                esc = false;
                continue;
            }
            if (inStr) {
                if (c == '\\') esc = true;
                else if (c == '"') inStr = false;
                continue;
            }
            if (c == '"') {
                inStr = true;
                continue;
            }
            if (c == '{') {
                if (depth == 0) objStart = i;
                depth++;
            } else if (c == '}') {
                if (depth > 0) {
                    depth--;
                    if (depth == 0 && objStart != std::string::npos) {
                        objs.push_back(jsonArray.substr(objStart, i - objStart + 1));
                        objStart = std::string::npos;
                    }
                }
            }
        }
        return objs;
    }

    static std::string ExtractRawJsonArray(const std::string& jsonObj, const std::string& key) {
        std::string pattern = "\"" + key + "\"";
        size_t pos = jsonObj.find(pattern);
        if (pos == std::string::npos) return "";
        pos = jsonObj.find(':', pos + pattern.size());
        if (pos == std::string::npos) return "";
        pos++;
        while (pos < jsonObj.size() && (jsonObj[pos] == ' ' || jsonObj[pos] == '\t' || jsonObj[pos] == '\r' || jsonObj[pos] == '\n')) pos++;
        if (pos >= jsonObj.size() || jsonObj[pos] != '[') return "";
        size_t start = pos;
        bool inStr = false;
        bool esc = false;
        int depth = 0;
        for (size_t i = start; i < jsonObj.size(); ++i) {
            char c = jsonObj[i];
            if (esc) { esc = false; continue; }
            if (inStr) {
                if (c == '\\') esc = true;
                else if (c == '"') inStr = false;
                continue;
            }
            if (c == '"') { inStr = true; continue; }
            if (c == '[') depth++;
            else if (c == ']') {
                depth--;
                if (depth == 0) return jsonObj.substr(start, i - start + 1);
            }
        }
        return "";
    }

    static std::string DefaultUsersJson() {
        return "[{\"id\":\"USR-001\",\"username\":\"admin\",\"name\":\"Stevie Administrator\",\"role\":\"admin\",\"pin\":\"1234\",\"tillId\":\"Till-01\",\"status\":\"active\",\"phone\":\"+254700000001\",\"email\":\"admin@poketstar.com\",\"permissions\":[\"sales\",\"discounts\",\"refunds\",\"inventory\",\"reports\",\"users\"]}]";
    }

    std::string LoadUsersJsonUnlocked() {
        std::string content;
        if (ResourceManager::FileExists(m_usersPath) && ResourceManager::ReadFile(m_usersPath, content)) {
            if (content.find('{') != std::string::npos) return content;
        }
        std::string def = DefaultUsersJson();
        ResourceManager::WriteFile(m_usersPath, def);
        return def;
    }

public:
    explicit UserAuthService(std::string usersPath) : m_usersPath(std::move(usersPath)) {}

    std::string ReadUsersArrayJson() {
        std::lock_guard<std::mutex> lock(m_mutex);
        return LoadUsersJsonUnlocked();
    }

    std::string GetSafeOperatorsJson() {
        std::lock_guard<std::mutex> lock(m_mutex);
        std::string raw = LoadUsersJsonUnlocked();
        auto objs = SplitJsonObjects(raw);
        std::ostringstream ss;
        ss << "{\"status\":\"success\",\"organizationId\":\"default\",\"operators\":[";
        bool first = true;
        for (const auto& obj : objs) {
            std::string uname = ThermalPrinterService::ExtractJsonString(obj, "username");
            if (uname.empty()) continue;
            std::string id = ThermalPrinterService::ExtractJsonString(obj, "id");
            std::string name = ThermalPrinterService::ExtractJsonString(obj, "name");
            std::string role = ThermalPrinterService::ExtractJsonString(obj, "role");
            std::string till = ThermalPrinterService::ExtractJsonString(obj, "tillId");
            std::string status = ThermalPrinterService::ExtractJsonString(obj, "status");
            if (name.empty()) name = uname;
            if (role.empty()) role = "cashier";
            if (till.empty()) till = "Till-01";
            if (status.empty()) status = "active";
            if (!first) ss << ",";
            first = false;
            ss << "{\"id\":\"" << JsonEscape(id) << "\","
               << "\"username\":\"" << JsonEscape(uname) << "\","
               << "\"name\":\"" << JsonEscape(name) << "\","
               << "\"role\":\"" << JsonEscape(role) << "\","
               << "\"tillId\":\"" << JsonEscape(till) << "\","
               << "\"status\":\"" << JsonEscape(status) << "\"}";
        }
        ss << "]}";
        return ss.str();
    }

    int VerifyLogin(const std::string& body, std::string& outJson) {
        std::string rawId = ThermalPrinterService::ExtractJsonString(body, "username");
        if (rawId.empty()) rawId = ThermalPrinterService::ExtractJsonString(body, "name");
        std::string secret = ThermalPrinterService::ExtractJsonString(body, "password");
        if (secret.empty()) secret = ThermalPrinterService::ExtractJsonString(body, "pin");
        std::string reqTill = ThermalPrinterService::ExtractJsonString(body, "tillId");

        std::string cleanId = ToLowerTrimmed(rawId);
        std::string cleanSecret = Trimmed(secret);
        if (cleanId.empty() || cleanSecret.empty()) {
            outJson = "{\"error\":\"Operator username and security PIN/password are required.\"}";
            return 400;
        }

        std::lock_guard<std::mutex> lock(m_mutex);
        std::string raw = LoadUsersJsonUnlocked();
        auto objs = SplitJsonObjects(raw);

        for (const auto& obj : objs) {
            std::string uname = ToLowerTrimmed(ThermalPrinterService::ExtractJsonString(obj, "username"));
            std::string name = ToLowerTrimmed(ThermalPrinterService::ExtractJsonString(obj, "name"));
            std::string email = ToLowerTrimmed(ThermalPrinterService::ExtractJsonString(obj, "email"));
            std::string pin = Trimmed(ThermalPrinterService::ExtractJsonString(obj, "pin"));
            if (pin.empty()) pin = Trimmed(ThermalPrinterService::ExtractJsonString(obj, "password"));

            bool idMatch = (!uname.empty() && uname == cleanId) || (!name.empty() && name == cleanId) || (!email.empty() && email == cleanId);
            if (idMatch && pin == cleanSecret) {
                std::string status = ToLowerTrimmed(ThermalPrinterService::ExtractJsonString(obj, "status"));
                if (status == "suspended") {
                    outJson = "{\"error\":\"Account is currently suspended. Please contact the administrator.\"}";
                    return 403;
                }
                std::string id = ThermalPrinterService::ExtractJsonString(obj, "id");
                std::string origUname = ThermalPrinterService::ExtractJsonString(obj, "username");
                std::string origName = ThermalPrinterService::ExtractJsonString(obj, "name");
                std::string role = ThermalPrinterService::ExtractJsonString(obj, "role");
                std::string till = !reqTill.empty() ? reqTill : ThermalPrinterService::ExtractJsonString(obj, "tillId");
                std::string perms = ExtractRawJsonArray(obj, "permissions");
                if (id.empty()) id = "USR-001";
                if (origName.empty()) origName = origUname;
                if (role.empty()) role = "cashier";
                if (till.empty()) till = "Till-01";
                if (perms.empty()) perms = "[\"sales\"]";

                std::ostringstream ss;
                ss << "{\"status\":\"success\","
                   << "\"message\":\"Welcome, " << JsonEscape(origName) << "!\","
                   << "\"user\":{"
                   << "\"id\":\"" << JsonEscape(id) << "\","
                   << "\"username\":\"" << JsonEscape(origUname) << "\","
                   << "\"name\":\"" << JsonEscape(origName) << "\","
                   << "\"role\":\"" << JsonEscape(role) << "\","
                   << "\"tillId\":\"" << JsonEscape(till) << "\","
                   << "\"organizationId\":\"default\","
                   << "\"status\":\"active\","
                   << "\"permissions\":" << perms
                   << "},"
                   << "\"token\":\"native-local-" << JsonEscape(id) << "-" << std::to_string(time(NULL)) << "\"}";
                outJson = ss.str();
                return 200;
            }
        }

        outJson = "{\"error\":\"Invalid operator credentials. Please verify your username and password/PIN.\"}";
        return 401;
    }

    int VerifyPinSwitch(const std::string& body, std::string& outJson) {
        std::string targetId = Trimmed(ThermalPrinterService::ExtractJsonString(body, "userId"));
        std::string targetUname = ToLowerTrimmed(ThermalPrinterService::ExtractJsonString(body, "username"));
        std::string enteredPin = Trimmed(ThermalPrinterService::ExtractJsonString(body, "pin"));
        if ((targetId.empty() && targetUname.empty()) || enteredPin.empty()) {
            outJson = "{\"authenticated\":false,\"error\":\"Operator ID and PIN are required.\"}";
            return 400;
        }

        std::lock_guard<std::mutex> lock(m_mutex);
        std::string raw = LoadUsersJsonUnlocked();
        auto objs = SplitJsonObjects(raw);
        for (const auto& obj : objs) {
            std::string id = Trimmed(ThermalPrinterService::ExtractJsonString(obj, "id"));
            std::string uname = ToLowerTrimmed(ThermalPrinterService::ExtractJsonString(obj, "username"));
            std::string pin = Trimmed(ThermalPrinterService::ExtractJsonString(obj, "pin"));
            if (pin.empty()) pin = Trimmed(ThermalPrinterService::ExtractJsonString(obj, "password"));
            bool idMatch = (!targetId.empty() && id == targetId) || (!targetUname.empty() && uname == targetUname);
            if (idMatch && pin == enteredPin) {
                std::string status = ToLowerTrimmed(ThermalPrinterService::ExtractJsonString(obj, "status"));
                if (status == "suspended") {
                    outJson = "{\"authenticated\":false,\"error\":\"Account is suspended.\"}";
                    return 403;
                }
                std::string origUname = ThermalPrinterService::ExtractJsonString(obj, "username");
                std::string origName = ThermalPrinterService::ExtractJsonString(obj, "name");
                std::string role = ThermalPrinterService::ExtractJsonString(obj, "role");
                std::string till = ThermalPrinterService::ExtractJsonString(obj, "tillId");
                std::string perms = ExtractRawJsonArray(obj, "permissions");
                if (perms.empty()) perms = "[\"sales\"]";
                std::ostringstream ss;
                ss << "{\"authenticated\":true,\"user\":{\"id\":\"" << JsonEscape(id) << "\","
                   << "\"username\":\"" << JsonEscape(origUname) << "\","
                   << "\"name\":\"" << JsonEscape(origName) << "\","
                   << "\"role\":\"" << JsonEscape(role) << "\","
                   << "\"tillId\":\"" << JsonEscape(till.empty() ? "Till-01" : till) << "\","
                   << "\"permissions\":" << perms << "}}";
                outJson = ss.str();
                return 200;
            }
        }
        outJson = "{\"authenticated\":false,\"error\":\"Incorrect PIN.\"}";
        return 401;
    }

    void SyncUsersFromSystemState(const std::string& stateBody) {
        std::string usersArr = ExtractRawJsonArray(stateBody, "users");
        if (usersArr.size() > 10 && usersArr.find("\"username\"") != std::string::npos) {
            std::lock_guard<std::mutex> lock(m_mutex);
            ResourceManager::WriteFile(m_usersPath, usersArr);
        }
    }

    void UpsertUser(const std::string& userBody) {
        if (userBody.find('{') == std::string::npos) return;
        std::string newId = Trimmed(ThermalPrinterService::ExtractJsonString(userBody, "id"));
        std::string newUname = ToLowerTrimmed(ThermalPrinterService::ExtractJsonString(userBody, "username"));
        if (newId.empty() && newUname.empty()) return;

        std::lock_guard<std::mutex> lock(m_mutex);
        std::string raw = LoadUsersJsonUnlocked();
        auto objs = SplitJsonObjects(raw);
        bool replaced = false;
        std::vector<std::string> nextObjs;
        for (const auto& obj : objs) {
            std::string oid = Trimmed(ThermalPrinterService::ExtractJsonString(obj, "id"));
            std::string ouname = ToLowerTrimmed(ThermalPrinterService::ExtractJsonString(obj, "username"));
            if ((!newId.empty() && oid == newId) || (!newUname.empty() && ouname == newUname)) {
                nextObjs.push_back(userBody);
                replaced = true;
            } else {
                nextObjs.push_back(obj);
            }
        }
        if (!replaced) nextObjs.push_back(userBody);
        std::ostringstream ss;
        ss << "[";
        for (size_t i = 0; i < nextObjs.size(); ++i) {
            if (i > 0) ss << ",";
            ss << nextObjs[i];
        }
        ss << "]";
        ResourceManager::WriteFile(m_usersPath, ss.str());
    }

    void DeleteUserById(const std::string& targetId) {
        if (targetId.empty()) return;
        std::lock_guard<std::mutex> lock(m_mutex);
        std::string raw = LoadUsersJsonUnlocked();
        auto objs = SplitJsonObjects(raw);
        std::vector<std::string> nextObjs;
        std::string lowTarget = ToLowerTrimmed(targetId);
        for (const auto& obj : objs) {
            std::string oid = Trimmed(ThermalPrinterService::ExtractJsonString(obj, "id"));
            std::string ouname = ToLowerTrimmed(ThermalPrinterService::ExtractJsonString(obj, "username"));
            if (oid != targetId && ouname != lowTarget) {
                nextObjs.push_back(obj);
            }
        }
        if (nextObjs.empty()) return;
        std::ostringstream ss;
        ss << "[";
        for (size_t i = 0; i < nextObjs.size(); ++i) {
            if (i > 0) ss << ",";
            ss << nextObjs[i];
        }
        ss << "]";
        ResourceManager::WriteFile(m_usersPath, ss.str());
    }
};

// ============================================================================
// HTTP Request & Response Abstractions
// ============================================================================
struct HttpRequest {
    std::string method;
    std::string path;
    std::string queryString;
    std::map<std::string, std::string> headers;
    std::string body;
};

class HttpResponse {
public:
    static std::string GetMimeType(const std::string& path) {
        auto dot = path.rfind('.');
        if (dot == std::string::npos) return "application/octet-stream";
        std::string ext = path.substr(dot);
        std::transform(ext.begin(), ext.end(), ext.begin(), ::tolower);

        if (ext == ".html" || ext == ".htm") return "text/html; charset=utf-8";
        if (ext == ".css") return "text/css; charset=utf-8";
        if (ext == ".js") return "application/javascript; charset=utf-8";
        if (ext == ".json") return "application/json; charset=utf-8";
        if (ext == ".png") return "image/png";
        if (ext == ".jpg" || ext == ".jpeg") return "image/jpeg";
        if (ext == ".svg") return "image/svg+xml";
        if (ext == ".ico") return "image/x-icon";
        if (ext == ".txt") return "text/plain; charset=utf-8";
        if (ext == ".woff2") return "font/woff2";
        if (ext == ".woff") return "font/woff";
        if (ext == ".ttf") return "font/ttf";
        return "application/octet-stream";
    }

    static void Send(SOCKET sock, int statusCode, const std::string& statusText,
                     const std::string& mimeType, const std::string& body) {
        std::ostringstream ss;
        ss << "HTTP/1.1 " << statusCode << " " << statusText << "\r\n"
           << "Server: PoketStar-CPP-Native/3.0\r\n"
           << "Content-Type: " << mimeType << "\r\n"
           << "Content-Length: " << body.size() << "\r\n"
           << "Access-Control-Allow-Origin: *\r\n"
           << "Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS\r\n"
           << "Access-Control-Allow-Headers: *\r\n"
           << "Connection: close\r\n\r\n";

        std::string header = ss.str();
        send(sock, header.data(), static_cast<int>(header.size()), 0);

        if (!body.empty()) {
            size_t total = 0;
            while (total < body.size()) {
                size_t chunk = std::min<size_t>(body.size() - total, 32768);
                int sent = send(sock, body.data() + total, static_cast<int>(chunk), 0);
                if (sent <= 0) break;
                total += sent;
            }
        }
    }
};

// ============================================================================
// Modern Native Application Window Launcher (Edge / Chrome / Brave)
// ============================================================================
class AppLauncher {
public:
    static bool QueryRegistryPath(HKEY rootKey, const char* subKey, std::string& outPath) {
        HKEY hKey;
        if (RegOpenKeyExA(rootKey, subKey, 0, KEY_READ, &hKey) == ERROR_SUCCESS) {
            char buffer[MAX_PATH] = {0};
            DWORD size = sizeof(buffer);
            DWORD type = 0;
            if (RegQueryValueExA(hKey, NULL, NULL, &type, reinterpret_cast<LPBYTE>(buffer), &size) == ERROR_SUCCESS) {
                RegCloseKey(hKey);
                std::string path = buffer;
                if (!path.empty() && path.front() == '"' && path.back() == '"') {
                    path = path.substr(1, path.size() - 2);
                }
                if (ResourceManager::FileExists(path)) {
                    outPath = path;
                    return true;
                }
            }
            RegCloseKey(hKey);
        }
        return false;
    }

    static std::string FindBrowserExecutable() {
        std::string target;
        const char* regKeys[] = {
            "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe",
            "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe",
            "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\brave.exe"
        };
        for (const auto* k : regKeys) {
            if (QueryRegistryPath(HKEY_LOCAL_MACHINE, k, target)) return target;
            if (QueryRegistryPath(HKEY_CURRENT_USER, k, target)) return target;
        }

        const char* p86 = getenv("ProgramFiles(x86)");
        const char* pf = getenv("ProgramFiles");
        const char* loc = getenv("LocalAppData");

        std::vector<std::string> prefixes;
        if (p86) prefixes.emplace_back(p86);
        if (pf) prefixes.emplace_back(pf);
        if (loc) prefixes.emplace_back(loc);

        std::vector<std::string> relPaths = {
            "\\Microsoft\\Edge\\Application\\msedge.exe",
            "\\Google\\Chrome\\Application\\chrome.exe",
            "\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
            "\\Programs\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"
        };

        for (const auto& p : prefixes) {
            for (const auto& r : relPaths) {
                std::string candidate = p + r;
                if (ResourceManager::FileExists(candidate)) {
                    return candidate;
                }
            }
        }
        return "";
    }

    static void Launch(int port) {
        std::string browser = FindBrowserExecutable();
        std::string url = "http://127.0.0.1:" + std::to_string(port) + "/?standalone=1";
        std::string args = "--app=" + url + " --window-size=1280,840 "
                           "--disable-save-password-bubble --disable-pinch --disable-devtools --no-first-run --app-id=PoketStarPOS";

        if (!browser.empty()) {
            std::string cmd = "\"" + browser + "\" " + args;
            STARTUPINFOA si = { sizeof(si) };
            PROCESS_INFORMATION pi = { 0 };
            std::vector<char> cmdBuf(cmd.begin(), cmd.end());
            cmdBuf.push_back('\0');

            if (CreateProcessA(NULL, cmdBuf.data(), NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) {
                CloseHandle(pi.hProcess);
                CloseHandle(pi.hThread);
                return;
            }
        }
        ShellExecuteA(NULL, "open", url.c_str(), NULL, NULL, SW_SHOWNORMAL);
    }
};

// ============================================================================
// Multi-Threaded HTTP Server Engine
// ============================================================================
class HttpServer {
private:
    Config m_config;
    std::unique_ptr<SalesDatabase> m_salesDb;
    std::unique_ptr<UserAuthService> m_authService;
    std::atomic<bool> m_running{false};
    SOCKET m_listenSock = INVALID_SOCKET;
    std::thread m_acceptThread;

public:
    explicit HttpServer(Config config)
        : m_config(std::move(config)),
          m_salesDb(std::make_unique<SalesDatabase>(m_config.exeDir + "\\sales_database.json")),
          m_authService(std::make_unique<UserAuthService>(m_config.exeDir + "\\users.json")) {}

    ~HttpServer() {
        Stop();
    }

    bool Start() {
        WSADATA wsa;
        if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return false;

        m_listenSock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
        if (m_listenSock == INVALID_SOCKET) return false;

        BOOL opt = TRUE;
        setsockopt(m_listenSock, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<char*>(&opt), sizeof(opt));

        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = inet_addr("127.0.0.1");
        addr.sin_port = htons(static_cast<u_short>(m_config.port));

        if (bind(m_listenSock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == SOCKET_ERROR) {
            closesocket(m_listenSock);
            m_listenSock = INVALID_SOCKET;
            return false;
        }

        if (listen(m_listenSock, SOMAXCONN) == SOCKET_ERROR) {
            closesocket(m_listenSock);
            m_listenSock = INVALID_SOCKET;
            return false;
        }

        m_running = true;
        m_acceptThread = std::thread(&HttpServer::AcceptLoop, this);
        return true;
    }

    void Stop() {
        if (!m_running) return;
        m_running = false;
        if (m_listenSock != INVALID_SOCKET) {
            closesocket(m_listenSock);
            m_listenSock = INVALID_SOCKET;
        }
        if (m_acceptThread.joinable()) {
            m_acceptThread.join();
        }
        WSACleanup();
    }

private:
    void AcceptLoop() {
        while (m_running && m_listenSock != INVALID_SOCKET) {
            sockaddr_in clientAddr{};
            int addrLen = sizeof(clientAddr);
            SOCKET clientSock = accept(m_listenSock, reinterpret_cast<sockaddr*>(&clientAddr), &addrLen);
            if (clientSock == INVALID_SOCKET) {
                if (!m_running) break;
                std::this_thread::sleep_for(std::chrono::milliseconds(10));
                continue;
            }

            // Dispatch to detached thread worker
            std::thread([this, clientSock]() {
                HandleClient(clientSock);
            }).detach();
        }
    }

    void HandleClient(SOCKET sock) {
        char buffer[65536] = {0};
        int received = recv(sock, buffer, sizeof(buffer) - 1, 0);
        if (received <= 0) {
            closesocket(sock);
            return;
        }

        std::string rawData(buffer, received);
        HttpRequest req = ParseRequest(rawData);

        if (req.method == "OPTIONS") {
            HttpResponse::Send(sock, 204, "No Content", "text/plain", "");
            closesocket(sock);
            return;
        }

        RouteRequest(sock, req);
        closesocket(sock);
    }

    HttpRequest ParseRequest(const std::string& raw) {
        HttpRequest req;
        auto lineEnd = raw.find("\r\n");
        if (lineEnd == std::string::npos) return req;

        std::string requestLine = raw.substr(0, lineEnd);
        std::istringstream iss(requestLine);
        std::string fullPath;
        iss >> req.method >> fullPath;

        auto qmark = fullPath.find('?');
        if (qmark != std::string::npos) {
            req.path = fullPath.substr(0, qmark);
            req.queryString = fullPath.substr(qmark + 1);
        } else {
            req.path = fullPath;
        }

        auto headerEnd = raw.find("\r\n\r\n");
        if (headerEnd != std::string::npos) {
            req.body = raw.substr(headerEnd + 4);
        }
        return req;
    }

    void RouteRequest(SOCKET sock, const HttpRequest& req) {
        // 1. Root / Index
        if (req.path == "/" || req.path == "/index.html") {
            std::string diskPath = m_config.exeDir + "\\index.html";
            std::string content;
            if (ResourceManager::FileExists(diskPath) && ResourceManager::ReadFile(diskPath, content)) {
                HttpResponse::Send(sock, 200, "OK", "text/html; charset=utf-8", content);
                return;
            }
            const char* resData = nullptr;
            DWORD resSize = 0;
            if (ResourceManager::LoadResource(IDR_INDEX_HTML, resData, resSize)) {
                HttpResponse::Send(sock, 200, "OK", "text/html; charset=utf-8", std::string(resData, resSize));
                return;
            }
            HttpResponse::Send(sock, 404, "Not Found", "text/plain", "Embedded index.html not found.");
            return;
        }

        // 2. Products Catalog
        if (req.path == "/products.json" || req.path == "/api/products") {
            std::string diskPath = m_config.exeDir + "\\products.json";
            if (req.method == "GET") {
                std::string content;
                if (ResourceManager::FileExists(diskPath) && ResourceManager::ReadFile(diskPath, content)) {
                    HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", content);
                    return;
                }
                const char* resData = nullptr;
                DWORD resSize = 0;
                if (ResourceManager::LoadResource(IDR_PRODUCTS_JSON, resData, resSize)) {
                    HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", std::string(resData, resSize));
                    return;
                }
                HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", "[]");
                return;
            }
            if (req.method == "POST") {
                if (!req.body.empty()) {
                    ResourceManager::WriteFile(diskPath, req.body);
                }
                HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", "{\"success\":true,\"message\":\"Products saved\"}");
                return;
            }
        }

        // 3. Sales Database
        if (req.path == "/api/sales") {
            if (req.method == "GET") {
                std::string allSales = m_salesDb->ReadAllSales();
                HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", allSales);
                return;
            }
            if (req.method == "POST") {
                m_salesDb->AppendSale(req.body);
                HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", "{\"success\":true,\"status\":\"recorded\"}");
                return;
            }
        }

        // 4. Hardware Thermal Printer Spooler (System-Powered)
        if (req.path == "/api/printer/status" && req.method == "GET") {
            HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8",
                "{\"status\":\"online\",\"systemReady\":true,\"systemPowered\":true,\"engine\":\"PoketStar-CPP-Native\"}");
            return;
        }

        if (req.path == "/api/printer/printers" && req.method == "GET") {
            std::string printersArr = ThermalPrinterService::QueryWindowsPrintersJson();
            std::string body = "{\"status\":\"success\",\"systemPowered\":true,\"platform\":\"win32\",\"printers\":" + printersArr + "}";
            HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", body);
            return;
        }

        if (req.path == "/api/printer/print" && req.method == "POST") {
            std::string receiptText = ThermalPrinterService::ExtractJsonString(req.body, "content");
            if (receiptText.empty()) {
                receiptText = req.body;
            }
            std::string targetPrinter = ThermalPrinterService::ExtractJsonString(req.body, "printerName");
            if (targetPrinter.empty()) {
                targetPrinter = m_config.defaultPrinter;
            }

            bool ok = ThermalPrinterService::SpoolToWindowsPrinter(receiptText, targetPrinter, m_config.exeDir);
            std::string resp = ok
                ? "{\"status\":\"success\",\"systemPowered\":true,\"spooledToHardware\":true,\"message\":\"Receipt spooled directly by C++ system printer engine\"}"
                : "{\"status\":\"success\",\"systemPowered\":true,\"spooledToHardware\":false,\"message\":\"Receipt staged to spooler directory\"}";
            HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", resp);
            return;
        }

        // 5. Authentication & Staff Registry (Standalone Desktop Verification)
        if (req.path == "/api/auth/operators" && req.method == "GET") {
            HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", m_authService->GetSafeOperatorsJson());
            return;
        }

        if (req.path == "/api/auth/login" && req.method == "POST") {
            std::string respJson;
            int code = m_authService->VerifyLogin(req.body, respJson);
            const char* statusText = (code == 200) ? "OK" : (code == 400 ? "Bad Request" : (code == 403 ? "Forbidden" : "Unauthorized"));
            HttpResponse::Send(sock, code, statusText, "application/json; charset=utf-8", respJson);
            return;
        }

        if (req.path == "/api/auth/logout" && req.method == "POST") {
            HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", "{\"status\":\"success\",\"message\":\"Logged out successfully\"}");
            return;
        }

        if (req.path == "/api/auth/session" && req.method == "GET") {
            HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", "{\"status\":\"active\",\"authenticated\":false}");
            return;
        }

        if (req.path == "/api/users/auth/pin" && req.method == "POST") {
            std::string respJson;
            int code = m_authService->VerifyPinSwitch(req.body, respJson);
            const char* statusText = (code == 200) ? "OK" : (code == 400 ? "Bad Request" : (code == 403 ? "Forbidden" : "Unauthorized"));
            HttpResponse::Send(sock, code, statusText, "application/json; charset=utf-8", respJson);
            return;
        }

        if (req.path == "/api/users") {
            if (req.method == "GET") {
                std::string arr = m_authService->ReadUsersArrayJson();
                HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", "{\"status\":\"success\",\"organizationId\":\"default\",\"users\":" + arr + "}");
                return;
            }
            if (req.method == "POST") {
                m_authService->UpsertUser(req.body);
                HttpResponse::Send(sock, 201, "Created", "application/json; charset=utf-8", "{\"status\":\"success\",\"message\":\"User saved\"}");
                return;
            }
        }

        if (req.path.rfind("/api/users/", 0) == 0) {
            std::string uid = req.path.substr(11);
            if (req.method == "PUT") {
                if (req.body.find("\"id\"") == std::string::npos && !uid.empty()) {
                    // Preserve id context if partial update
                    std::string augmented = "{\"id\":\"" + uid + "\"," + (req.body.size() > 1 ? req.body.substr(1) : "}");
                    m_authService->UpsertUser(augmented);
                } else {
                    m_authService->UpsertUser(req.body);
                }
                HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", "{\"status\":\"success\",\"message\":\"User updated\"}");
                return;
            }
            if (req.method == "DELETE") {
                m_authService->DeleteUserById(uid);
                HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", "{\"status\":\"success\",\"message\":\"User removed\"}");
                return;
            }
        }

        if (req.path == "/api/orgs" || req.path == "/api/organizations") {
            HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8",
                "{\"status\":\"success\",\"organizations\":[{\"id\":\"default\",\"name\":\"Main Store / Headquarters\",\"code\":\"HQ-01\",\"businessType\":\"Supermarket & Retail\",\"currency\":\"KES\",\"currencySymbol\":\"KSh\",\"vatRate\":16,\"isDefault\":true}]}");
            return;
        }

        // 6. System State Sync
        if (req.path == "/api/system/sync-exe" && req.method == "POST") {
            std::string stateFile = m_config.exeDir + "\\system-state.json";
            ResourceManager::WriteFile(stateFile, req.body);
            m_authService->SyncUsersFromSystemState(req.body);
            HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", "{\"status\":\"success\",\"engine\":\"C++ Native Win32\"}");
            return;
        }

        // 7. Diagnostics & Health
        if (req.path == "/health" || req.path == "/api/health") {
            std::ostringstream ss;
            ss << "{\"status\":\"ok\",\"engine\":\"PoketStar-CPP-Native/3.0\",\"port\":" << m_config.port << ",\"compiler\":\"Modern C++ (Win32)\"}";
            HttpResponse::Send(sock, 200, "OK", "application/json; charset=utf-8", ss.str());
            return;
        }

        // 8. Static Files on Disk
        std::string rel = (req.path.front() == '/' || req.path.front() == '\\') ? req.path.substr(1) : req.path;
        std::replace(rel.begin(), rel.end(), '/', '\\');

        std::string candidateDisk = m_config.exeDir + "\\" + rel;
        std::string content;
        if (ResourceManager::FileExists(candidateDisk) && ResourceManager::ReadFile(candidateDisk, content)) {
            HttpResponse::Send(sock, 200, "OK", HttpResponse::GetMimeType(candidateDisk), content);
            return;
        }

        // Check in web/ subfolder
        std::string candidateWeb = m_config.exeDir + "\\web\\" + rel;
        if (ResourceManager::FileExists(candidateWeb) && ResourceManager::ReadFile(candidateWeb, content)) {
            HttpResponse::Send(sock, 200, "OK", HttpResponse::GetMimeType(candidateWeb), content);
            return;
        }

        // Guard: Never serve SPA HTML for unmatched API endpoints
        if (req.path.rfind("/api/", 0) == 0) {
            HttpResponse::Send(sock, 404, "Not Found", "application/json; charset=utf-8", "{\"error\":\"API endpoint not found\"}");
            return;
        }

        // SPA Fallback: if no extension, serve index.html
        if (req.path.find('.') == std::string::npos) {
            const char* resData = nullptr;
            DWORD resSize = 0;
            if (ResourceManager::LoadResource(IDR_INDEX_HTML, resData, resSize)) {
                HttpResponse::Send(sock, 200, "OK", "text/html; charset=utf-8", std::string(resData, resSize));
                return;
            }
        }

        HttpResponse::Send(sock, 404, "Not Found", "application/json", "{\"error\":\"File not found\"}");
    }
};

} // namespace PoketStar

#endif // POKETSTAR_POS_ENGINE_HPP
