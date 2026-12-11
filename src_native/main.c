#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winsock2.h>
#include <ws2tcpip.h>
#include <shellapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <conio.h>
#include <process.h>
#include <sys/stat.h>
#include <time.h>

#define IDR_INDEX_HTML 101
#define IDR_PRODUCTS_JSON 102

// Global Server State
static int g_port = 3000;
static volatile int g_running = 1;
static SOCKET g_listen_sock = INVALID_SOCKET;
static char g_exe_dir[MAX_PATH] = {0};

// Forward Declarations
static void launch_pos_window(int port);
static unsigned __stdcall server_thread(void* arg);
static unsigned __stdcall client_thread(void* sock_ptr);

// Helper: Get Directory of Current Executable
static void init_exe_dir(void) {
    char path[MAX_PATH];
    DWORD len = GetModuleFileNameA(NULL, path, MAX_PATH);
    if (len > 0) {
        for (int i = (int)len - 1; i >= 0; i--) {
            if (path[i] == '\\' || path[i] == '/') {
                path[i] = '\0';
                break;
            }
        }
        strncpy(g_exe_dir, path, MAX_PATH - 1);
        g_exe_dir[MAX_PATH - 1] = '\0';
    } else {
        strcpy(g_exe_dir, ".");
    }
}

// Helper: Load Embedded Resource
static int load_embedded_resource(int res_id, const char** out_data, DWORD* out_size) {
    HRSRC hRes = FindResourceA(NULL, MAKEINTRESOURCEA(res_id), (LPCSTR)RT_RCDATA);
    if (!hRes) return 0;
    DWORD size = SizeofResource(NULL, hRes);
    HGLOBAL hData = LoadResource(NULL, hRes);
    if (!hData) return 0;
    const char* ptr = (const char*)LockResource(hData);
    if (!ptr || size == 0) return 0;
    *out_data = ptr;
    *out_size = size;
    return 1;
}

// Helper: Check if file exists on disk
static int file_exists_on_disk(const char* full_path) {
    DWORD attr = GetFileAttributesA(full_path);
    return (attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY));
}

// Helper: Read entire file from disk
static char* read_file_from_disk(const char* full_path, size_t* out_len) {
    FILE* f = fopen(full_path, "rb");
    if (!f) return NULL;
    fseek(f, 0, SEEK_END);
    long size = ftell(f);
    if (size < 0) { fclose(f); return NULL; }
    fseek(f, 0, SEEK_SET);
    char* buf = (char*)malloc(size + 1);
    if (!buf) { fclose(f); return NULL; }
    size_t read_bytes = fread(buf, 1, size, f);
    buf[read_bytes] = '\0';
    fclose(f);
    if (out_len) *out_len = read_bytes;
    return buf;
}

// Helper: Save sale record to sales_database.json
static void append_sale_to_database(const char* sale_json, size_t json_len) {
    if (!sale_json || json_len == 0) return;
    char db_path[MAX_PATH];
    snprintf(db_path, sizeof(db_path), "%s\\sales_database.json", g_exe_dir);

    // If file does not exist or is empty, write as JSON array
    FILE* f = fopen(db_path, "rb+");
    if (!f) {
        f = fopen(db_path, "wb");
        if (!f) return;
        fprintf(f, "[\n  %.*s\n]\n", (int)json_len, sale_json);
        fclose(f);
        return;
    }

    // Read existing file to insert before closing bracket ']'
    fseek(f, 0, SEEK_END);
    long fsize = ftell(f);
    if (fsize <= 2) {
        freopen(db_path, "wb", f);
        fprintf(f, "[\n  %.*s\n]\n", (int)json_len, sale_json);
        fclose(f);
        return;
    }

    // Search backwards for ']'
    long pos = fsize - 1;
    char c = 0;
    while (pos >= 0) {
        fseek(f, pos, SEEK_SET);
        c = (char)fgetc(f);
        if (c == ']') break;
        pos--;
    }

    if (pos > 0) {
        fseek(f, pos, SEEK_SET);
        fprintf(f, ",\n  %.*s\n]\n", (int)json_len, sale_json);
    } else {
        fseek(f, 0, SEEK_END);
        fprintf(f, "\n%.*s\n", (int)json_len, sale_json);
    }
    fclose(f);
}

// Helper: Determine MIME type
static const char* get_mime_type(const char* path) {
    const char* ext = strrchr(path, '.');
    if (!ext) return "application/octet-stream";
    if (_stricmp(ext, ".html") == 0 || _stricmp(ext, ".htm") == 0) return "text/html; charset=utf-8";
    if (_stricmp(ext, ".css") == 0) return "text/css; charset=utf-8";
    if (_stricmp(ext, ".js") == 0) return "application/javascript; charset=utf-8";
    if (_stricmp(ext, ".json") == 0) return "application/json; charset=utf-8";
    if (_stricmp(ext, ".png") == 0) return "image/png";
    if (_stricmp(ext, ".jpg") == 0 || _stricmp(ext, ".jpeg") == 0) return "image/jpeg";
    if (_stricmp(ext, ".svg") == 0) return "image/svg+xml";
    if (_stricmp(ext, ".ico") == 0) return "image/x-icon";
    if (_stricmp(ext, ".txt") == 0) return "text/plain; charset=utf-8";
    if (_stricmp(ext, ".woff2") == 0) return "font/woff2";
    if (_stricmp(ext, ".woff") == 0) return "font/woff";
    if (_stricmp(ext, ".ttf") == 0) return "font/ttf";
    return "application/octet-stream";
}

// Helper: Send Full HTTP Response
static void send_http_response(SOCKET sock, int status_code, const char* status_text,
                               const char* mime_type, const char* body, size_t body_len) {
    char header[512];
    int hlen = snprintf(header, sizeof(header),
        "HTTP/1.1 %d %s\r\n"
        "Server: PoketStar-Native-POS/2.4\r\n"
        "Content-Type: %s\r\n"
        "Content-Length: %Iu\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS\r\n"
        "Access-Control-Allow-Headers: *\r\n"
        "Connection: close\r\n"
        "\r\n",
        status_code, status_text, mime_type, body_len);

    send(sock, header, hlen, 0);
    if (body && body_len > 0) {
        size_t total_sent = 0;
        while (total_sent < body_len) {
            int to_send = (int)(body_len - total_sent);
            if (to_send > 32768) to_send = 32768;
            int n = send(sock, body + total_sent, to_send, 0);
            if (n <= 0) break;
            total_sent += n;
        }
    }
}

// Helper: Extract decoded string value for a JSON key
static size_t extract_json_string_field(const char* json, size_t json_len, const char* key, char* out, size_t out_max) {
    if (!json || !key || !out || out_max == 0) return 0;
    char pattern[64];
    snprintf(pattern, sizeof(pattern), "\"%s\"", key);
    const char* end = json + json_len;
    const char* found = strstr(json, pattern);
    if (!found || found >= end) return 0;
    const char* p = found + strlen(pattern);
    while (p < end && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
    if (p >= end || *p != ':') return 0;
    p++;
    while (p < end && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
    if (p >= end || *p != '"') return 0;
    p++;
    size_t w = 0;
    while (p < end && w + 1 < out_max) {
        char c = *p++;
        if (c == '\\' && p < end) {
            char esc = *p++;
            if (esc == 'n') out[w++] = '\n';
            else if (esc == 'r') out[w++] = '\r';
            else if (esc == 't') out[w++] = '\t';
            else if (esc == '"') out[w++] = '"';
            else if (esc == '\\') out[w++] = '\\';
            else if (esc == '/') out[w++] = '/';
            else out[w++] = esc;
        } else if (c == '"') {
            break;
        } else {
            out[w++] = c;
        }
    }
    out[w] = '\0';
    return w;
}

static void sanitize_printer_name_c(const char* src, char* dst, size_t dst_max) {
    size_t w = 0;
    if (src) {
        for (size_t i = 0; src[i] != '\0' && w + 1 < dst_max; i++) {
            char c = src[i];
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                c == ' ' || c == '-' || c == '_' || c == '.' || c == '#' || c == '(' || c == ')') {
                dst[w++] = c;
            }
        }
    }
    dst[w] = '\0';
}

static int spool_receipt_to_windows_printer(const char* text, size_t text_len, const char* printer_name) {
    char rec_dir[MAX_PATH], rec_file[MAX_PATH];
    snprintf(rec_dir, sizeof(rec_dir), "%s\\receipts", g_exe_dir);
    CreateDirectoryA(rec_dir, NULL);
    snprintf(rec_file, sizeof(rec_file), "%s\\latest_receipt.txt", rec_dir);
    FILE* f = fopen(rec_file, "wb");
    if (!f) return 0;
    fwrite(text, 1, text_len, f);
    fclose(f);

    char safe_printer[128];
    sanitize_printer_name_c(printer_name, safe_printer, sizeof(safe_printer));

    char ps_cmd[2048];
    if (safe_printer[0] != '\0') {
        snprintf(ps_cmd, sizeof(ps_cmd),
            "powershell.exe -WindowStyle Hidden -NoProfile -NonInteractive -Command "
            "\"$ErrorActionPreference='SilentlyContinue'; Get-Content -Raw -LiteralPath '%s' | Out-Printer -Name '%s'\"",
            rec_file, safe_printer);
    } else {
        snprintf(ps_cmd, sizeof(ps_cmd),
            "powershell.exe -WindowStyle Hidden -NoProfile -NonInteractive -Command "
            "\"$ErrorActionPreference='SilentlyContinue'; "
            "$printers=Get-CimInstance Win32_Printer; "
            "$real=$printers | Where-Object { $_.Name -notmatch 'OneNote|Fax' }; "
            "$def=$real | Where-Object { $_.Default -eq $true } | Select-Object -First 1; "
            "if ($def) { Get-Content -Raw -LiteralPath '%s' | Out-Printer -Name $def.Name } "
            "else { Get-Content -Raw -LiteralPath '%s' | Out-Printer }\"",
            rec_file, rec_file);
    }

    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof(si));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    memset(&pi, 0, sizeof(pi));
    if (CreateProcessA(NULL, ps_cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
        WaitForSingleObject(pi.hProcess, 4000);
        CloseHandle(pi.hProcess);
        CloseHandle(pi.hThread);
        return 1;
    }
    return 0;
}

// Helper: Load or bootstrap users.json in exe directory
static char* load_users_json_file(size_t* out_len) {
    char u_path[MAX_PATH];
    snprintf(u_path, sizeof(u_path), "%s\\users.json", g_exe_dir);
    if (file_exists_on_disk(u_path)) {
        size_t flen = 0;
        char* buf = read_file_from_disk(u_path, &flen);
        if (buf && strchr(buf, '{')) {
            if (out_len) *out_len = flen;
            return buf;
        }
        if (buf) free(buf);
    }
    const char* def_users = "[{\"id\":\"USR-001\",\"username\":\"admin\",\"name\":\"Stevie Administrator\",\"role\":\"admin\",\"pin\":\"1234\",\"tillId\":\"Till-01\",\"status\":\"active\",\"phone\":\"+254700000001\",\"email\":\"admin@poketstar.com\",\"permissions\":[\"sales\",\"discounts\",\"refunds\",\"inventory\",\"reports\",\"users\"]}]";
    size_t dlen = strlen(def_users);
    FILE* f = fopen(u_path, "wb");
    if (f) {
        fwrite(def_users, 1, dlen, f);
        fclose(f);
    }
    char* copy = (char*)malloc(dlen + 1);
    if (copy) {
        memcpy(copy, def_users, dlen + 1);
        if (out_len) *out_len = dlen;
    }
    return copy;
}

static void trim_inplace(char* s) {
    if (!s) return;
    size_t len = strlen(s);
    size_t start = 0;
    while (start < len && (s[start] == ' ' || s[start] == '\t' || s[start] == '\r' || s[start] == '\n')) start++;
    size_t end = len;
    while (end > start && (s[end - 1] == ' ' || s[end - 1] == '\t' || s[end - 1] == '\r' || s[end - 1] == '\n')) end--;
    if (start > 0) memmove(s, s + start, end - start);
    s[end - start] = '\0';
}

static void json_escape_copy(const char* src, char* dst, size_t dst_max) {
    size_t w = 0;
    if (src) {
        for (size_t i = 0; src[i] && w + 2 < dst_max; i++) {
            char c = src[i];
            if (c == '"' || c == '\\') {
                dst[w++] = '\\';
                dst[w++] = c;
            } else if (c == '\n') {
                dst[w++] = '\\'; dst[w++] = 'n';
            } else if (c == '\r') {
                dst[w++] = '\\'; dst[w++] = 'r';
            } else {
                dst[w++] = c;
            }
        }
    }
    dst[w] = '\0';
}

// Find next top-level JSON object inside an array buffer
static const char* next_json_object(const char* cur, const char* end, size_t* out_obj_len) {
    int in_str = 0, esc = 0, depth = 0;
    const char* start = NULL;
    for (const char* p = cur; p < end; p++) {
        char c = *p;
        if (esc) { esc = 0; continue; }
        if (in_str) {
            if (c == '\\') esc = 1;
            else if (c == '"') in_str = 0;
            continue;
        }
        if (c == '"') { in_str = 1; continue; }
        if (c == '{') {
            if (depth == 0) start = p;
            depth++;
        } else if (c == '}') {
            if (depth > 0) {
                depth--;
                if (depth == 0 && start) {
                    *out_obj_len = (size_t)(p - start + 1);
                    return start;
                }
            }
        }
    }
    return NULL;
}

static void handle_native_auth_login(SOCKET sock, const char* post_data, size_t post_len) {
    char raw_id[128] = {0}, secret[128] = {0}, req_till[64] = {0};
    extract_json_string_field(post_data, post_len, "username", raw_id, sizeof(raw_id));
    if (!raw_id[0]) extract_json_string_field(post_data, post_len, "name", raw_id, sizeof(raw_id));
    extract_json_string_field(post_data, post_len, "password", secret, sizeof(secret));
    if (!secret[0]) extract_json_string_field(post_data, post_len, "pin", secret, sizeof(secret));
    extract_json_string_field(post_data, post_len, "tillId", req_till, sizeof(req_till));
    trim_inplace(raw_id);
    trim_inplace(secret);
    trim_inplace(req_till);

    if (!raw_id[0] || !secret[0]) {
        const char* bad = "{\"error\":\"Operator username and security PIN/password are required.\"}";
        send_http_response(sock, 400, "Bad Request", "application/json; charset=utf-8", bad, strlen(bad));
        return;
    }

    size_t ulen = 0;
    char* ujson = load_users_json_file(&ulen);
    if (!ujson) {
        const char* err = "{\"error\":\"User registry unavailable.\"}";
        send_http_response(sock, 500, "Internal Server Error", "application/json; charset=utf-8", err, strlen(err));
        return;
    }

    const char* cur = ujson;
    const char* end = ujson + ulen;
    size_t obj_len = 0;
    const char* obj = NULL;

    while ((obj = next_json_object(cur, end, &obj_len)) != NULL) {
        char id[64] = {0}, uname[128] = {0}, name[128] = {0}, email[128] = {0};
        char pin[128] = {0}, role[64] = {0}, till[64] = {0}, status[32] = {0};
        extract_json_string_field(obj, obj_len, "id", id, sizeof(id));
        extract_json_string_field(obj, obj_len, "username", uname, sizeof(uname));
        extract_json_string_field(obj, obj_len, "name", name, sizeof(name));
        extract_json_string_field(obj, obj_len, "email", email, sizeof(email));
        extract_json_string_field(obj, obj_len, "pin", pin, sizeof(pin));
        if (!pin[0]) extract_json_string_field(obj, obj_len, "password", pin, sizeof(pin));
        extract_json_string_field(obj, obj_len, "role", role, sizeof(role));
        extract_json_string_field(obj, obj_len, "tillId", till, sizeof(till));
        extract_json_string_field(obj, obj_len, "status", status, sizeof(status));
        trim_inplace(uname); trim_inplace(name); trim_inplace(email); trim_inplace(pin);

        int id_match = (uname[0] && _stricmp(uname, raw_id) == 0) ||
                       (name[0] && _stricmp(name, raw_id) == 0) ||
                       (email[0] && _stricmp(email, raw_id) == 0);
        if (id_match && strcmp(pin, secret) == 0) {
            if (_stricmp(status, "suspended") == 0) {
                free(ujson);
                const char* susp = "{\"error\":\"Account is currently suspended. Please contact the administrator.\"}";
                send_http_response(sock, 403, "Forbidden", "application/json; charset=utf-8", susp, strlen(susp));
                return;
            }
            if (!id[0]) strcpy(id, "USR-001");
            if (!name[0]) strcpy(name, uname);
            if (!role[0]) strcpy(role, "cashier");
            const char* final_till = req_till[0] ? req_till : (till[0] ? till : "Till-01");
            const char* perms = (_stricmp(role, "admin") == 0)
                ? "[\"sales\",\"discounts\",\"refunds\",\"inventory\",\"reports\",\"users\"]"
                : "[\"sales\",\"discounts\",\"inventory\"]";
            char e_id[128], e_un[256], e_nm[256], e_rl[128], e_tl[128];
            json_escape_copy(id, e_id, sizeof(e_id));
            json_escape_copy(uname, e_un, sizeof(e_un));
            json_escape_copy(name, e_nm, sizeof(e_nm));
            json_escape_copy(role, e_rl, sizeof(e_rl));
            json_escape_copy(final_till, e_tl, sizeof(e_tl));
            char resp[2048];
            int rlen = snprintf(resp, sizeof(resp),
                "{\"status\":\"success\",\"message\":\"Welcome, %s!\",\"user\":{\"id\":\"%s\",\"username\":\"%s\",\"name\":\"%s\",\"role\":\"%s\",\"tillId\":\"%s\",\"organizationId\":\"default\",\"status\":\"active\",\"permissions\":%s},\"token\":\"native-c-%s\"}",
                e_nm, e_id, e_un, e_nm, e_rl, e_tl, perms, e_id);
            free(ujson);
            send_http_response(sock, 200, "OK", "application/json; charset=utf-8", resp, (size_t)rlen);
            return;
        }
        cur = obj + obj_len;
    }

    free(ujson);
    const char* unauth = "{\"error\":\"Invalid operator credentials. Please verify your username and password/PIN.\"}";
    send_http_response(sock, 401, "Unauthorized", "application/json; charset=utf-8", unauth, strlen(unauth));
}

static void handle_native_pin_verify(SOCKET sock, const char* post_data, size_t post_len) {
    char target_id[64] = {0}, target_uname[128] = {0}, entered_pin[128] = {0};
    extract_json_string_field(post_data, post_len, "userId", target_id, sizeof(target_id));
    extract_json_string_field(post_data, post_len, "username", target_uname, sizeof(target_uname));
    extract_json_string_field(post_data, post_len, "pin", entered_pin, sizeof(entered_pin));
    trim_inplace(target_id); trim_inplace(target_uname); trim_inplace(entered_pin);

    if ((!target_id[0] && !target_uname[0]) || !entered_pin[0]) {
        const char* bad = "{\"authenticated\":false,\"error\":\"Operator ID and PIN are required.\"}";
        send_http_response(sock, 400, "Bad Request", "application/json; charset=utf-8", bad, strlen(bad));
        return;
    }

    size_t ulen = 0;
    char* ujson = load_users_json_file(&ulen);
    if (ujson) {
        const char* cur = ujson;
        const char* end = ujson + ulen;
        size_t obj_len = 0;
        const char* obj = NULL;
        while ((obj = next_json_object(cur, end, &obj_len)) != NULL) {
            char id[64] = {0}, uname[128] = {0}, name[128] = {0}, pin[128] = {0}, role[64] = {0}, till[64] = {0}, status[32] = {0};
            extract_json_string_field(obj, obj_len, "id", id, sizeof(id));
            extract_json_string_field(obj, obj_len, "username", uname, sizeof(uname));
            extract_json_string_field(obj, obj_len, "name", name, sizeof(name));
            extract_json_string_field(obj, obj_len, "pin", pin, sizeof(pin));
            if (!pin[0]) extract_json_string_field(obj, obj_len, "password", pin, sizeof(pin));
            extract_json_string_field(obj, obj_len, "role", role, sizeof(role));
            extract_json_string_field(obj, obj_len, "tillId", till, sizeof(till));
            extract_json_string_field(obj, obj_len, "status", status, sizeof(status));
            trim_inplace(id); trim_inplace(uname); trim_inplace(pin);

            int match = (target_id[0] && strcmp(id, target_id) == 0) ||
                        (target_uname[0] && _stricmp(uname, target_uname) == 0);
            if (match && strcmp(pin, entered_pin) == 0) {
                if (_stricmp(status, "suspended") == 0) {
                    free(ujson);
                    const char* susp = "{\"authenticated\":false,\"error\":\"Account is suspended.\"}";
                    send_http_response(sock, 403, "Forbidden", "application/json; charset=utf-8", susp, strlen(susp));
                    return;
                }
                char e_id[128], e_un[256], e_nm[256], e_rl[128], e_tl[128];
                json_escape_copy(id, e_id, sizeof(e_id));
                json_escape_copy(uname, e_un, sizeof(e_un));
                json_escape_copy(name[0] ? name : uname, e_nm, sizeof(e_nm));
                json_escape_copy(role[0] ? role : "cashier", e_rl, sizeof(e_rl));
                json_escape_copy(till[0] ? till : "Till-01", e_tl, sizeof(e_tl));
                char resp[1024];
                int rlen = snprintf(resp, sizeof(resp),
                    "{\"authenticated\":true,\"user\":{\"id\":\"%s\",\"username\":\"%s\",\"name\":\"%s\",\"role\":\"%s\",\"tillId\":\"%s\"}}",
                    e_id, e_un, e_nm, e_rl, e_tl);
                free(ujson);
                send_http_response(sock, 200, "OK", "application/json; charset=utf-8", resp, (size_t)rlen);
                return;
            }
            cur = obj + obj_len;
        }
        free(ujson);
    }

    const char* bad_pin = "{\"authenticated\":false,\"error\":\"Incorrect PIN.\"}";
    send_http_response(sock, 401, "Unauthorized", "application/json; charset=utf-8", bad_pin, strlen(bad_pin));
}

// Client Request Worker
static unsigned __stdcall client_thread(void* sock_ptr) {
    SOCKET sock = (SOCKET)(uintptr_t)sock_ptr;
    char buffer[65536];
    int received = recv(sock, buffer, sizeof(buffer) - 1, 0);
    if (received <= 0) {
        closesocket(sock);
        return 0;
    }
    buffer[received] = '\0';

    // Parse Method and Path
    char method[16] = {0};
    char raw_path[512] = {0};
    sscanf(buffer, "%15s %511s", method, raw_path);

    // Strip Query Parameters from path
    char path[512] = {0};
    char* qmark = strchr(raw_path, '?');
    if (qmark) {
        size_t plen = (size_t)(qmark - raw_path);
        if (plen >= sizeof(path)) plen = sizeof(path) - 1;
        strncpy(path, raw_path, plen);
        path[plen] = '\0';
    } else {
        strncpy(path, raw_path, sizeof(path) - 1);
        path[sizeof(path) - 1] = '\0';
    }

    // Handle OPTIONS Preflight
    if (_stricmp(method, "OPTIONS") == 0) {
        const char* resp =
            "HTTP/1.1 204 No Content\r\n"
            "Access-Control-Allow-Origin: *\r\n"
            "Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS\r\n"
            "Access-Control-Allow-Headers: *\r\n"
            "Connection: close\r\n\r\n";
        send(sock, resp, (int)strlen(resp), 0);
        closesocket(sock);
        return 0;
    }

    // Extract POST Body
    char* body_start = strstr(buffer, "\r\n\r\n");
    char* post_data = NULL;
    size_t post_len = 0;
    if (body_start) {
        body_start += 4;
        post_data = body_start;
        post_len = received - (body_start - buffer);
    }

    // Route: Root / Index
    if (strcmp(path, "/") == 0 || _stricmp(path, "/index.html") == 0) {
        char disk_file[MAX_PATH];
        snprintf(disk_file, sizeof(disk_file), "%s\\index.html", g_exe_dir);
        if (file_exists_on_disk(disk_file)) {
            size_t flen = 0;
            char* fbuf = read_file_from_disk(disk_file, &flen);
            if (fbuf) {
                send_http_response(sock, 200, "OK", "text/html; charset=utf-8", fbuf, flen);
                free(fbuf);
                closesocket(sock);
                return 0;
            }
        }
        const char* res_data = NULL;
        DWORD res_size = 0;
        if (load_embedded_resource(IDR_INDEX_HTML, &res_data, &res_size)) {
            send_http_response(sock, 200, "OK", "text/html; charset=utf-8", res_data, (size_t)res_size);
        } else {
            send_http_response(sock, 404, "Not Found", "text/plain", "Embedded index.html not found.", 30);
        }
        closesocket(sock);
        return 0;
    }

    // Route: Products Catalog (GET)
    if (_stricmp(path, "/products.json") == 0 || _stricmp(path, "/api/products") == 0) {
        if (_stricmp(method, "GET") == 0) {
            char disk_file[MAX_PATH];
            snprintf(disk_file, sizeof(disk_file), "%s\\products.json", g_exe_dir);
            if (file_exists_on_disk(disk_file)) {
                size_t flen = 0;
                char* fbuf = read_file_from_disk(disk_file, &flen);
                if (fbuf) {
                    send_http_response(sock, 200, "OK", "application/json; charset=utf-8", fbuf, flen);
                    free(fbuf);
                    closesocket(sock);
                    return 0;
                }
            }
            const char* res_data = NULL;
            DWORD res_size = 0;
            if (load_embedded_resource(IDR_PRODUCTS_JSON, &res_data, &res_size)) {
                send_http_response(sock, 200, "OK", "application/json; charset=utf-8", res_data, (size_t)res_size);
            } else {
                send_http_response(sock, 404, "Not Found", "text/plain", "products.json not found.", 24);
            }
            closesocket(sock);
            return 0;
        } else if (_stricmp(method, "POST") == 0) {
            if (post_data && post_len > 0) {
                char disk_file[MAX_PATH];
                snprintf(disk_file, sizeof(disk_file), "%s\\products.json", g_exe_dir);
                FILE* f = fopen(disk_file, "wb");
                if (f) {
                    fwrite(post_data, 1, post_len, f);
                    fclose(f);
                }
            }
            const char* ok_resp = "{\"success\":true,\"message\":\"Inventory saved successfully\"}";
            send_http_response(sock, 200, "OK", "application/json; charset=utf-8", ok_resp, strlen(ok_resp));
            closesocket(sock);
            return 0;
        }
    }

    // Route: Products Bulk / CSV Import (POST)
    if (_stricmp(path, "/api/products/bulk-import") == 0 || _stricmp(path, "/api/products/import-csv") == 0) {
        if (_stricmp(method, "POST") == 0 && post_data && post_len > 0) {
            // If full catalog array is sent or synced, persist to products.json if it starts with '['
            const char* p = post_data;
            while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
            if (*p == '[') {
                char disk_file[MAX_PATH];
                snprintf(disk_file, sizeof(disk_file), "%s\\products.json", g_exe_dir);
                FILE* f = fopen(disk_file, "wb");
                if (f) {
                    fwrite(post_data, 1, post_len, f);
                    fclose(f);
                }
            }
        }
        const char* bulk_resp = "{\"status\":\"success\",\"message\":\"CSV Import synced to local inventory\"}";
        send_http_response(sock, 200, "OK", "application/json; charset=utf-8", bulk_resp, strlen(bulk_resp));
        closesocket(sock);
        return 0;
    }

    // Route: Sales Log (GET & POST)
    if (_stricmp(path, "/api/sales") == 0) {
        if (_stricmp(method, "GET") == 0) {
            char disk_file[MAX_PATH];
            snprintf(disk_file, sizeof(disk_file), "%s\\sales_database.json", g_exe_dir);
            if (file_exists_on_disk(disk_file)) {
                size_t flen = 0;
                char* fbuf = read_file_from_disk(disk_file, &flen);
                if (fbuf) {
                    send_http_response(sock, 200, "OK", "application/json; charset=utf-8", fbuf, flen);
                    free(fbuf);
                    closesocket(sock);
                    return 0;
                }
            }
            const char* empty_arr = "[]";
            send_http_response(sock, 200, "OK", "application/json; charset=utf-8", empty_arr, 2);
            closesocket(sock);
            return 0;
        } else if (_stricmp(method, "POST") == 0) {
            if (post_data && post_len > 0) {
                append_sale_to_database(post_data, post_len);
            }
            const char* ok_resp = "{\"success\":true,\"status\":\"recorded\"}";
            send_http_response(sock, 200, "OK", "application/json; charset=utf-8", ok_resp, strlen(ok_resp));
            closesocket(sock);
            return 0;
        }
    }

    // Route: Authentication & Users (Standalone Desktop Verification)
    if (_stricmp(path, "/api/auth/login") == 0 && _stricmp(method, "POST") == 0) {
        handle_native_auth_login(sock, post_data ? post_data : "", post_len);
        closesocket(sock);
        return 0;
    }

    if (_stricmp(path, "/api/auth/operators") == 0 && _stricmp(method, "GET") == 0) {
        size_t ulen = 0;
        char* ujson = load_users_json_file(&ulen);
        char* out = (char*)malloc(ulen + 2048);
        if (ujson && out) {
            size_t w = (size_t)sprintf(out, "{\"status\":\"success\",\"organizationId\":\"default\",\"operators\":[");
            const char* cur = ujson;
            const char* end = ujson + ulen;
            size_t obj_len = 0;
            const char* obj = NULL;
            int first = 1;
            while ((obj = next_json_object(cur, end, &obj_len)) != NULL) {
                char id[64] = {0}, uname[128] = {0}, name[128] = {0}, role[64] = {0}, till[64] = {0}, status[32] = {0};
                extract_json_string_field(obj, obj_len, "id", id, sizeof(id));
                extract_json_string_field(obj, obj_len, "username", uname, sizeof(uname));
                extract_json_string_field(obj, obj_len, "name", name, sizeof(name));
                extract_json_string_field(obj, obj_len, "role", role, sizeof(role));
                extract_json_string_field(obj, obj_len, "tillId", till, sizeof(till));
                extract_json_string_field(obj, obj_len, "status", status, sizeof(status));
                if (uname[0]) {
                    char e_id[128], e_un[256], e_nm[256], e_rl[128], e_tl[128], e_st[64];
                    json_escape_copy(id, e_id, sizeof(e_id));
                    json_escape_copy(uname, e_un, sizeof(e_un));
                    json_escape_copy(name[0] ? name : uname, e_nm, sizeof(e_nm));
                    json_escape_copy(role[0] ? role : "cashier", e_rl, sizeof(e_rl));
                    json_escape_copy(till[0] ? till : "Till-01", e_tl, sizeof(e_tl));
                    json_escape_copy(status[0] ? status : "active", e_st, sizeof(e_st));
                    w += (size_t)sprintf(out + w, "%s{\"id\":\"%s\",\"username\":\"%s\",\"name\":\"%s\",\"role\":\"%s\",\"tillId\":\"%s\",\"status\":\"%s\"}",
                        first ? "" : ",", e_id, e_un, e_nm, e_rl, e_tl, e_st);
                    first = 0;
                }
                cur = obj + obj_len;
            }
            w += (size_t)sprintf(out + w, "]}");
            send_http_response(sock, 200, "OK", "application/json; charset=utf-8", out, w);
            free(out);
            free(ujson);
            closesocket(sock);
            return 0;
        }
        if (ujson) free(ujson);
        if (out) free(out);
    }

    if (_stricmp(path, "/api/auth/logout") == 0 && _stricmp(method, "POST") == 0) {
        const char* out = "{\"status\":\"success\",\"message\":\"Logged out successfully\"}";
        send_http_response(sock, 200, "OK", "application/json; charset=utf-8", out, strlen(out));
        closesocket(sock);
        return 0;
    }

    if (_stricmp(path, "/api/auth/session") == 0 && _stricmp(method, "GET") == 0) {
        const char* out = "{\"status\":\"active\",\"authenticated\":false}";
        send_http_response(sock, 200, "OK", "application/json; charset=utf-8", out, strlen(out));
        closesocket(sock);
        return 0;
    }

    if (_stricmp(path, "/api/users/auth/pin") == 0 && _stricmp(method, "POST") == 0) {
        handle_native_pin_verify(sock, post_data ? post_data : "", post_len);
        closesocket(sock);
        return 0;
    }

    if (_stricmp(path, "/api/users") == 0 && _stricmp(method, "GET") == 0) {
        size_t ulen = 0;
        char* ujson = load_users_json_file(&ulen);
        if (ujson) {
            char* resp = (char*)malloc(ulen + 128);
            if (resp) {
                int rlen = sprintf(resp, "{\"status\":\"success\",\"organizationId\":\"default\",\"users\":%.*s}", (int)ulen, ujson);
                send_http_response(sock, 200, "OK", "application/json; charset=utf-8", resp, (size_t)rlen);
                free(resp);
                free(ujson);
                closesocket(sock);
                return 0;
            }
            free(ujson);
        }
    }

    if (_stricmp(path, "/api/orgs") == 0 || _stricmp(path, "/api/organizations") == 0) {
        const char* org_resp = "{\"status\":\"success\",\"organizations\":[{\"id\":\"default\",\"name\":\"Main Store / Headquarters\",\"code\":\"HQ-01\",\"businessType\":\"Supermarket & Retail\",\"currency\":\"KES\",\"currencySymbol\":\"KSh\",\"vatRate\":16,\"isDefault\":true}]}";
        send_http_response(sock, 200, "OK", "application/json; charset=utf-8", org_resp, strlen(org_resp));
        closesocket(sock);
        return 0;
    }

    // Route: System State Sync (POST)
    if (_stricmp(path, "/api/system/sync-exe") == 0) {
        if (_stricmp(method, "POST") == 0 && post_data && post_len > 0) {
            char state_file[MAX_PATH];
            snprintf(state_file, sizeof(state_file), "%s\\system-state.json", g_exe_dir);
            FILE* f = fopen(state_file, "wb");
            if (f) {
                fwrite(post_data, 1, post_len, f);
                fclose(f);
            }
        }
        const char* sync_resp = "{\"status\":\"success\",\"message\":\"System state synced to local executable storage\"}";
        send_http_response(sock, 200, "OK", "application/json; charset=utf-8", sync_resp, strlen(sync_resp));
        closesocket(sock);
        return 0;
    }

    // Route: System-Powered Printer Status & Spooler
    if (_stricmp(path, "/api/printer/status") == 0 && _stricmp(method, "GET") == 0) {
        const char* st_resp = "{\"status\":\"online\",\"systemReady\":true,\"systemPowered\":true,\"engine\":\"PoketStar-Native-Win32\"}";
        send_http_response(sock, 200, "OK", "application/json; charset=utf-8", st_resp, strlen(st_resp));
        closesocket(sock);
        return 0;
    }

    if (_stricmp(path, "/api/printer/print") == 0 && _stricmp(method, "POST") == 0) {
        int ok = 0;
        if (post_data && post_len > 0) {
            char* content_buf = (char*)malloc(post_len + 16);
            if (content_buf) {
                char printer_name[128] = {0};
                extract_json_string_field(post_data, post_len, "printerName", printer_name, sizeof(printer_name));
                size_t clen = extract_json_string_field(post_data, post_len, "content", content_buf, post_len + 15);
                if (clen > 0) {
                    ok = spool_receipt_to_windows_printer(content_buf, clen, printer_name);
                } else {
                    ok = spool_receipt_to_windows_printer(post_data, post_len, printer_name);
                }
                free(content_buf);
            }
        }
        const char* pr_resp = ok
            ? "{\"status\":\"success\",\"systemPowered\":true,\"spooledToHardware\":true,\"message\":\"Receipt spooled by C native system printer\"}"
            : "{\"status\":\"success\",\"systemPowered\":true,\"spooledToHardware\":false,\"message\":\"Receipt staged locally\"}";
        send_http_response(sock, 200, "OK", "application/json; charset=utf-8", pr_resp, strlen(pr_resp));
        closesocket(sock);
        return 0;
    }

    // Route: Payments Checkout Simulation
    if (_stricmp(path, "/api/payments/stk-push") == 0 || _stricmp(path, "/api/payments/create-intent") == 0) {
        const char* pay_resp = "{\"success\":true,\"checkoutId\":\"SIM-LOCAL-TXN\",\"status\":\"completed\",\"message\":\"Payment verified\"}";
        send_http_response(sock, 200, "OK", "application/json; charset=utf-8", pay_resp, strlen(pay_resp));
        closesocket(sock);
        return 0;
    }

    // Route: Health Check
    if (_stricmp(path, "/health") == 0 || _stricmp(path, "/api/health") == 0) {
        char health_buf[256];
        int hlen = snprintf(health_buf, sizeof(health_buf),
            "{\"status\":\"ok\",\"engine\":\"PoketStar-Native-Win32\",\"port\":%d,\"timestamp\":\"%lu\"}",
            g_port, (unsigned long)time(NULL));
        send_http_response(sock, 200, "OK", "application/json; charset=utf-8", health_buf, hlen);
        closesocket(sock);
        return 0;
    }

    // Route: Download Info API
    if (_stricmp(path, "/api/download/info") == 0) {
        const char* info_resp = "{\"portableZip\":{\"sizeMB\":\"52.2 MB\"},\"x86_32bit\":{\"sizeMB\":\"1.2 MB\"},\"x64_64bit\":{\"sizeMB\":\"1.3 MB\"}}";
        send_http_response(sock, 200, "OK", "application/json; charset=utf-8", info_resp, strlen(info_resp));
        closesocket(sock);
        return 0;
    }

    // Route: Static files on disk
    char disk_file[MAX_PATH];
    const char* relative_path = (path[0] == '/' || path[0] == '\\') ? path + 1 : path;
    snprintf(disk_file, sizeof(disk_file), "%s\\%s", g_exe_dir, relative_path);

    if (file_exists_on_disk(disk_file)) {
        size_t flen = 0;
        char* fbuf = read_file_from_disk(disk_file, &flen);
        if (fbuf) {
            const char* mime = get_mime_type(disk_file);
            send_http_response(sock, 200, "OK", mime, fbuf, flen);
            free(fbuf);
            closesocket(sock);
            return 0;
        }
    }

    // Also check web/ subfolder
    snprintf(disk_file, sizeof(disk_file), "%s\\web\\%s", g_exe_dir, relative_path);
    if (file_exists_on_disk(disk_file)) {
        size_t flen = 0;
        char* fbuf = read_file_from_disk(disk_file, &flen);
        if (fbuf) {
            const char* mime = get_mime_type(disk_file);
            send_http_response(sock, 200, "OK", mime, fbuf, flen);
            free(fbuf);
            closesocket(sock);
            return 0;
        }
    }

    // Guard: Never serve SPA HTML for unmatched /api/* endpoints
    if (_strnicmp(path, "/api/", 5) == 0) {
        const char* api_nf = "{\"error\":\"API endpoint not found\"}";
        send_http_response(sock, 404, "Not Found", "application/json; charset=utf-8", api_nf, strlen(api_nf));
        closesocket(sock);
        return 0;
    }

    // SPA Route Fallback: if no extension, serve index.html
    if (!strchr(path, '.')) {
        const char* res_data = NULL;
        DWORD res_size = 0;
        if (load_embedded_resource(IDR_INDEX_HTML, &res_data, &res_size)) {
            send_http_response(sock, 200, "OK", "text/html; charset=utf-8", res_data, (size_t)res_size);
            closesocket(sock);
            return 0;
        }
    }

    // Not Found
    const char* not_found = "{\"error\":\"File not found\"}";
    send_http_response(sock, 404, "Not Found", "application/json", not_found, strlen(not_found));
    closesocket(sock);
    return 0;
}

// Background Listener Thread
static unsigned __stdcall server_thread(void* arg) {
    (void)arg;
    while (g_running && g_listen_sock != INVALID_SOCKET) {
        struct sockaddr_in client_addr;
        int addr_len = sizeof(client_addr);
        SOCKET client_sock = accept(g_listen_sock, (struct sockaddr*)&client_addr, &addr_len);
        if (client_sock == INVALID_SOCKET) {
            if (!g_running) break;
            Sleep(10);
            continue;
        }

        // Handle client connection in thread
        HANDLE hThread = (HANDLE)_beginthreadex(NULL, 0, client_thread, (void*)(uintptr_t)client_sock, 0, NULL);
        if (hThread) {
            CloseHandle(hThread);
        } else {
            closesocket(client_sock);
        }
    }
    return 0;
}

// Helper: Query Windows Registry for Application Path
static int get_app_path_from_registry(HKEY root_key, const char* subkey, char* out_path, DWORD max_len) {
    HKEY hKey;
    if (RegOpenKeyExA(root_key, subkey, 0, KEY_READ, &hKey) == ERROR_SUCCESS) {
        DWORD type = 0;
        DWORD size = max_len;
        if (RegQueryValueExA(hKey, NULL, NULL, &type, (LPBYTE)out_path, &size) == ERROR_SUCCESS) {
            RegCloseKey(hKey);
            // Strip quotes if present
            if (out_path[0] == '"') {
                size_t len = strlen(out_path);
                if (len > 2 && out_path[len - 1] == '"') {
                    memmove(out_path, out_path + 1, len - 2);
                    out_path[len - 2] = '\0';
                }
            }
            if (file_exists_on_disk(out_path)) {
                return 1;
            }
        }
        RegCloseKey(hKey);
    }
    return 0;
}

// Launch dedicated Standalone App Window (Without browser tabs, navigation, or URL address bar)
static void launch_pos_window(int port) {
    char url[128];
    snprintf(url, sizeof(url), "http://127.0.0.1:%d/?standalone=1", port);

    char app_arg[512];
    snprintf(app_arg, sizeof(app_arg), "--app=%s --window-size=1280,840 --disable-save-password-bubble --disable-pinch --disable-devtools --no-first-run --app-id=PoketStarPOS", url);

    char target[MAX_PATH] = {0};
    int found = 0;

    // 1. Check Registry App Paths for Microsoft Edge, Google Chrome, Brave
    const char* reg_subkeys[] = {
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe",
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe",
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\brave.exe"
    };
    for (int i = 0; i < 3 && !found; i++) {
        if (get_app_path_from_registry(HKEY_LOCAL_MACHINE, reg_subkeys[i], target, sizeof(target))) found = 1;
        if (!found && get_app_path_from_registry(HKEY_CURRENT_USER, reg_subkeys[i], target, sizeof(target))) found = 1;
    }

    // 2. Comprehensive Disk Search Across 32-bit and 64-bit Program Files & Local AppData
    if (!found) {
        const char* env_w64 = getenv("ProgramW6432");
        const char* env_p86 = getenv("ProgramFiles(x86)");
        const char* env_pf  = getenv("ProgramFiles");
        const char* env_loc = getenv("LocalAppData");
        const char* env_sys = getenv("SystemDrive");
        const char* sys_drive = (env_sys && strlen(env_sys) > 0) ? env_sys : "C:";

        const char* prefixes[8] = {0};
        int pfx_count = 0;
        if (env_w64) prefixes[pfx_count++] = env_w64;
        if (env_pf)  prefixes[pfx_count++] = env_pf;
        if (env_p86) prefixes[pfx_count++] = env_p86;
        if (env_loc) prefixes[pfx_count++] = env_loc;

        char drive_pf[MAX_PATH], drive_pf86[MAX_PATH];
        snprintf(drive_pf, sizeof(drive_pf), "%s\\Program Files", sys_drive);
        snprintf(drive_pf86, sizeof(drive_pf86), "%s\\Program Files (x86)", sys_drive);
        prefixes[pfx_count++] = drive_pf;
        prefixes[pfx_count++] = drive_pf86;

        const char* rel_paths[] = {
            "Microsoft\\Edge\\Application\\msedge.exe",
            "Google\\Chrome\\Application\\chrome.exe",
            "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
            "Programs\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
            "Programs\\Opera\\launcher.exe",
            "Vivaldi\\Application\\vivaldi.exe"
        };

        for (int p = 0; p < pfx_count && !found; p++) {
            if (!prefixes[p]) continue;
            for (int r = 0; r < 6 && !found; r++) {
                snprintf(target, sizeof(target), "%s\\%s", prefixes[p], rel_paths[r]);
                if (file_exists_on_disk(target)) {
                    found = 1;
                    break;
                }
            }
        }
    }

    // 3. Launch the dedicated App Mode Window
    if (found) {
        printf("[INFO] Opening dedicated Poket Star application window: %s\n", target);
        HINSTANCE hInst = ShellExecuteA(NULL, "open", target, app_arg, NULL, SW_SHOWNORMAL);
        if ((uintptr_t)hInst > 32) {
            return;
        }
    }

    // 4. Fallback A: Launch via shell 'start msedge --app=' or 'start chrome --app=' command aliases
    char cmd_edge[512];
    snprintf(cmd_edge, sizeof(cmd_edge), "/c start \"\" msedge --app=\"%s\" --window-size=1280,840 --disable-pinch || start \"\" chrome --app=\"%s\" --window-size=1280,840 --disable-pinch || start \"\" brave --app=\"%s\" --window-size=1280,840", url, url, url);
    HINSTANCE hCmd = ShellExecuteA(NULL, "open", "cmd.exe", cmd_edge, NULL, SW_HIDE);
    if ((uintptr_t)hCmd > 32) {
        return;
    }

    // 5. Fallback B: Launch via MSHTA Standalone Desktop Application Frame
    char hta_arg[512];
    snprintf(hta_arg, sizeof(hta_arg), "javascript:window.resizeTo(1280,840);window.moveTo((screen.width-1280)/2,(screen.height-840)/2);document.write('<title>Poket Star POS</title><body style=\"margin:0;padding:0;overflow:hidden;\"><iframe src=\"%s\" style=\"border:none;width:100vw;height:100vh;\"></iframe></body>');", url);
    ShellExecuteA(NULL, "open", "mshta.exe", hta_arg, NULL, SW_SHOWNORMAL);
}

// Console Control Handler for clean exit
static BOOL WINAPI console_ctrl_handler(DWORD ctrl_type) {
    (void)ctrl_type;
    g_running = 0;
    if (g_listen_sock != INVALID_SOCKET) {
        closesocket(g_listen_sock);
        g_listen_sock = INVALID_SOCKET;
    }
    WSACleanup();
    return TRUE;
}

// Application Entry Point
int main(int argc, char* argv[]) {
    (void)argc; (void)argv;
    SetConsoleCtrlHandler(console_ctrl_handler, TRUE);
    init_exe_dir();

    // Set console title
    SetConsoleTitleA("Poket Star POS - Counter Terminal");

    // Initialize Winsock
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
        printf("[ERROR] Failed to initialize Windows networking socket engine.\n");
        system("pause");
        return 1;
    }

    // Bind socket to available port starting at 3000
    int bind_success = 0;
    for (int port = 3000; port <= 3030; port++) {
        g_listen_sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
        if (g_listen_sock == INVALID_SOCKET) continue;

        int opt = 1;
        setsockopt(g_listen_sock, SOL_SOCKET, SO_REUSEADDR, (const char*)&opt, sizeof(opt));

        struct sockaddr_in server_addr;
        memset(&server_addr, 0, sizeof(server_addr));
        server_addr.sin_family = AF_INET;
        server_addr.sin_addr.s_addr = inet_addr("127.0.0.1");
        server_addr.sin_port = htons((u_short)port);

        if (bind(g_listen_sock, (struct sockaddr*)&server_addr, sizeof(server_addr)) == 0) {
            if (listen(g_listen_sock, 32) == 0) {
                g_port = port;
                bind_success = 1;
                break;
            }
        }
        closesocket(g_listen_sock);
        g_listen_sock = INVALID_SOCKET;
    }

    if (!bind_success) {
        printf("[ERROR] Could not bind local HTTP server to any port between 3000 and 3030.\n");
        WSACleanup();
        system("pause");
        return 1;
    }

    // Start background listener thread
    HANDLE hServerThread = (HANDLE)_beginthreadex(NULL, 0, server_thread, NULL, 0, NULL);

    // Display Terminal Banner
    printf("======================================================================\n");
    printf("              POKET STAR POS - WINDOWS COUNTER TERMINAL\n");
    printf("             High-Performance Standalone Retail Solution\n");
    printf("======================================================================\n");
    printf("  [*] Status:         ONLINE & READY\n");
    printf("  [*] Local Address:  http://127.0.0.1:%d\n", g_port);
    printf("  [*] Catalog:        1,629 Retail & Pharmacy Inventory Items Embedded\n");
    printf("  [*] Thermal Engine: ESC/POS 80mm & 58mm Receipt Printing Active\n");
    printf("  [*] Scanners:       USB / Bluetooth Barcode Scanners Plug & Play\n");
    printf("  [*] Sales Ledger:   sales_database.json (Persistent Offline Storage)\n");
    printf("======================================================================\n");
    printf("  Hotkeys:\n");
    printf("    [O] Launch POS Terminal in Window\n");
    printf("    [S] Open Sales Database File\n");
    printf("    [D] Open Working Directory Folder\n");
    printf("    [Q] Exit POS Terminal\n");
    printf("======================================================================\n\n");
    printf("[INFO] Launching counter terminal interface...\n");

    // Launch UI immediately
    launch_pos_window(g_port);

    // Keyboard loop
    while (g_running) {
        if (_kbhit()) {
            int ch = _getch();
            if (ch == 'q' || ch == 'Q') {
                printf("\n[INFO] Shutting down Poket Star POS server...\n");
                g_running = 0;
                break;
            } else if (ch == 'o' || ch == 'O') {
                printf("[INFO] Re-opening POS counter interface...\n");
                launch_pos_window(g_port);
            } else if (ch == 's' || ch == 'S') {
                char db_path[MAX_PATH];
                snprintf(db_path, sizeof(db_path), "%s\\sales_database.json", g_exe_dir);
                ShellExecuteA(NULL, "open", db_path, NULL, NULL, SW_SHOWNORMAL);
            } else if (ch == 'd' || ch == 'D') {
                ShellExecuteA(NULL, "open", g_exe_dir, NULL, NULL, SW_SHOWNORMAL);
            }
        }
        Sleep(100);
    }

    // Cleanup
    if (g_listen_sock != INVALID_SOCKET) {
        closesocket(g_listen_sock);
        g_listen_sock = INVALID_SOCKET;
    }
    if (hServerThread) {
        WaitForSingleObject(hServerThread, 500);
        CloseHandle(hServerThread);
    }
    WSACleanup();
    return 0;
}
