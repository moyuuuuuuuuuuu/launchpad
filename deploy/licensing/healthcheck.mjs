try {
  const response=await fetch('http://127.0.0.1:7193/healthz',{headers:{'X-Forwarded-For':'127.0.0.1'},redirect:'error',signal:AbortSignal.timeout(2000)});
  if(!response.ok||Number(response.headers.get('content-length'))>1024)throw 0;
  const text=await response.text();if(text.length>1024||JSON.parse(text).ok!==true)throw 0;
}catch{console.error('Licensing health check failed');process.exitCode=1;}
