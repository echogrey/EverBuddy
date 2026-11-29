#!/usr/bin/env python3
import select,socket,threading
SOCKET='/run/buddy-proxy/provider.sock'
def handle(client):
    upstream=socket.socket(socket.AF_UNIX)
    try:
        upstream.connect(SOCKET)
        while True:
            ready,_,_=select.select([client,upstream],[],[],120)
            if not ready:return
            for source in ready:
                data=source.recv(65536)
                if not data:return
                (upstream if source is client else client).sendall(data)
    except OSError:pass
    finally:client.close();upstream.close()
s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('127.0.0.1',3128));s.listen(16)
while True:
    c,_=s.accept();threading.Thread(target=handle,args=(c,),daemon=True).start()
