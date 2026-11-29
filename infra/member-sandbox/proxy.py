#!/usr/bin/env python3
"""Allow only Codex provider TLS tunnels; no credentials, mounted user files or other hosts."""
import os, select, socket, threading
SOCKET='/run/buddy-proxy/provider.sock'
ALLOWED={'chatgpt.com','chat.openai.com','api.openai.com','auth.openai.com'}
def relay(a,b):
    while True:
        ready,_,_=select.select([a,b],[],[],120)
        if not ready: return
        for source in ready:
            data=source.recv(65536)
            if not data:return
            (b if source is a else a).sendall(data)
def handle(client):
    upstream=None
    try:
        header=b''
        while b'\r\n\r\n' not in header and len(header)<8192:
            data=client.recv(1)
            if not data:return
            header+=data
        first=header.split(b'\r\n',1)[0].decode('ascii','strict').split(' ')
        if len(first)!=3 or first[0]!='CONNECT':client.sendall(b'HTTP/1.1 403 Forbidden\r\n\r\n');return
        host,sep,port=first[1].rpartition(':')
        if sep!=':' or port!='443' or host.lower() not in ALLOWED:client.sendall(b'HTTP/1.1 403 Forbidden\r\n\r\n');return
        upstream=socket.create_connection((host,443),timeout=15);client.sendall(b'HTTP/1.1 200 Connection Established\r\n\r\n');relay(client,upstream)
    except (OSError,ValueError,UnicodeError):pass
    finally:
        client.close()
        if upstream:upstream.close()
if os.path.exists(SOCKET):os.unlink(SOCKET)
s=socket.socket(socket.AF_UNIX);s.bind(SOCKET);os.chmod(SOCKET,0o600);s.listen(16)
while True:
    c,_=s.accept();threading.Thread(target=handle,args=(c,),daemon=True).start()
