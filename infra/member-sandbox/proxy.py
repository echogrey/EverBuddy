#!/usr/bin/env python3
"""Allow only Codex provider TLS tunnels; no credentials, mounted user files or other hosts."""
import os, select, socket, threading
SOCKET='/run/buddy-proxy/provider.sock'
ALLOWED={'chatgpt.com','chat.openai.com','api.openai.com','auth.openai.com'}
UPSTREAM=os.environ.get('BUDDY_UPSTREAM_PROXY_PORT','')
if UPSTREAM and (not UPSTREAM.isdigit() or not 1<=int(UPSTREAM)<=65535):raise ValueError('invalid proxy port')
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
        if UPSTREAM:
            upstream=socket.create_connection(('127.0.0.1',int(UPSTREAM)),timeout=15)
            upstream.sendall(('CONNECT '+host+':443 HTTP/1.1\r\nHost: '+host+':443\r\n\r\n').encode('ascii'))
            response=b''
            while b'\r\n\r\n' not in response and len(response)<8192:
                part=upstream.recv(1)
                if not part:return
                response+=part
            if not response.split(b'\r\n',1)[0].startswith(b'HTTP/1.1 200 ') and not response.split(b'\r\n',1)[0].startswith(b'HTTP/1.0 200 '):return
        else:upstream=socket.create_connection((host,443),timeout=15)
        client.sendall(b'HTTP/1.1 200 Connection Established\r\n\r\n');relay(client,upstream)
    except (OSError,ValueError,UnicodeError):pass
    finally:
        client.close()
        if upstream:upstream.close()
if os.path.exists(SOCKET):os.unlink(SOCKET)
s=socket.socket(socket.AF_UNIX);s.bind(SOCKET);os.chmod(SOCKET,0o600);s.listen(16)
while True:
    c,_=s.accept();threading.Thread(target=handle,args=(c,),daemon=True).start()
