// 共享：万花筒着色器 + 舞台（kaleidoscope.html 与 output.html 共用 —— 改这里两边都生效）
const DPR = Math.min(window.devicePixelRatio||1, 2);
const VERT = `
attribute vec2 p; varying vec2 v_uv;
void main(){ v_uv = p*0.5+0.5; gl_Position = vec4(p,0.0,1.0); }`;
const FRAG = `
precision highp float;
uniform sampler2D u_image;
uniform vec2 u_resolution;
uniform vec2 u_image_size;
uniform float u_rotation;
uniform float u_shader_on;
uniform float u_time;
uniform float u_filter_mode;
varying vec2 v_uv;
const float PI = 3.141592653589793;
mat2 rotate2d(float angle){ float s=sin(angle),c=cos(angle); return mat2(c,-s,s,c); }
vec2 coverUv(vec2 uv, vec2 resolution, vec2 imageSize){
  float screenAspect = resolution.x / resolution.y;
  float imageAspect = imageSize.x / imageSize.y;
  vec2 scale = imageAspect > screenAspect ? vec2(screenAspect/imageAspect,1.0) : vec2(1.0,imageAspect/screenAspect);
  return (uv-0.5)*scale+0.5;
}
vec2 safeUv(vec2 uv){ return clamp(uv, vec2(0.001), vec2(0.999)); }
vec3 saturateColor(vec3 color, float amount){
  float luma=dot(color,vec3(0.299,0.587,0.114));
  return mix(vec3(luma),color,amount);
}
float hash21(vec2 p){
  p = fract(p*vec2(123.34,456.21));
  p += dot(p,p+45.32);
  return fract(p.x*p.y);
}
float sparkleField(vec2 p, float density, float size, float drift){
  vec2 grid = floor((p+1.0)*density);
  vec2 cell = fract((p+1.0)*density)-0.5;
  float h = hash21(grid);
  vec2 pos = vec2(hash21(grid+1.7),hash21(grid+8.3))-0.5;
  float d = length(cell-pos);
  float pulse = 0.55 + 0.45*sin(u_time*drift + h*6.283);
  return smoothstep(size,0.0,d)*pulse*step(0.68,h);
}
float foregroundAlpha(vec4 px){
  if(px.a < 0.98) return px.a;
  float luma = dot(px.rgb, vec3(0.299,0.587,0.114));
  float hi = max(max(px.r, px.g), px.b);
  float lo = min(min(px.r, px.g), px.b);
  float chroma = hi - lo;
  float paperBg = smoothstep(0.70, 0.94, luma) * (1.0 - smoothstep(0.06, 0.24, chroma));
  return clamp(1.0 - paperBg, 0.0, 1.0);
}
vec4 cutoutSample(vec2 uv){
  vec4 px = texture2D(u_image, safeUv(uv));
  px.a = 1.0;   // 关闭纸感抠图：图实心填满，避免浅色区域被抠成黑点
  return px;
}
void main(){
  vec2 imageUv = coverUv(v_uv, u_resolution, u_image_size);
  if(u_shader_on < 0.5){
    vec2 baseUv = safeUv(imageUv);
    vec4 basePx = cutoutSample(baseUv);
    vec3 baseColor = basePx.rgb;
    float photoLift = smoothstep(0.0,0.8,v_uv.y)*0.08;
    baseColor += photoLift * basePx.a;
    gl_FragColor = vec4(baseColor,basePx.a); return;
  }

  vec2 p = (gl_FragCoord.xy - 0.5*u_resolution)/min(u_resolution.x,u_resolution.y);
  vec2 sourceP = p * rotate2d(u_rotation);
  float radius = length(p);
  float angle = atan(sourceP.y, sourceP.x);

  float slices = 8.0;
  float sector = 2.0*PI/slices;
  float wedge = mod(angle + PI, sector);
  float folded = abs(wedge - sector*0.5);

  float breathing = 1.0 + 0.012*sin(u_time*0.7 + radius*8.0);
  vec2 mirrorP = vec2(cos(folded), sin(folded)) * radius * breathing;
  mirrorP *= rotate2d(-0.22 + u_rotation*0.18);

  vec2 kUv = coverUv(mirrorP*0.88 + 0.5, u_resolution, u_image_size);
  vec2 detailUv = coverUv((mirrorP*0.74 + vec2(0.045*sin(u_time*0.23), 0.035*cos(u_time*0.19))) + 0.5, u_resolution, u_image_size);

  vec4 kPx = cutoutSample(kUv);
  vec4 detailPx = cutoutSample(detailUv);

  float baseWeight = max(kPx.a, 0.001);
  float detailWeight = detailPx.a * 0.18;
  vec3 color = (kPx.rgb*baseWeight + detailPx.rgb*detailWeight) /
    max(baseWeight + detailWeight, 0.001);
  float alpha = clamp(max(kPx.a, detailPx.a*0.72), 0.0, 1.0);

  float seam = min(abs(wedge), abs(wedge-sector));
  float seamLine = smoothstep(0.018, 0.0, seam);
  float innerGlow = smoothstep(0.52, 0.08, radius);
  float rim = smoothstep(0.49, 0.43, radius);

  color = saturateColor(color, 1.16);
  color *= 1.04 + innerGlow*0.08;
  color += seamLine * vec3(0.16,0.14,0.10);
  color = mix(color, vec3(0.96,0.94,0.88), rim*0.09);
  color *= smoothstep(0.58, 0.48, radius);
  color = pow(clamp(color,0.0,1.0), vec3(0.92));

  if(u_filter_mode < 0.5){
    float dust = sparkleField(p + vec2(u_time*0.006,-u_time*0.004), 10.0, 0.20, 0.45);
    color = saturateColor(color, 0.58);
    color = mix(color, vec3(0.98,0.94,0.88), 0.05);
    // 去掉漂浮光点(气泡感): color += dust*vec3(0.12,0.10,0.08)*alpha;
  } else if(u_filter_mode < 1.5){
    float bubbles = sparkleField(p + vec2(sin(u_time*0.18)*0.04,u_time*0.012), 11.0, 0.21, 0.55);
    vec3 pastel = vec3(0.95,0.82,1.0);
    vec3 sunny = vec3(1.0,0.90,0.64);
    color = saturateColor(color, 1.06);
    color = mix(color, pastel, 0.10);
    color = mix(color, sunny, 0.05*smoothstep(0.56,0.04,radius));
    color += bubbles*vec3(0.42,0.58,0.72)*alpha;
  } else if(u_filter_mode < 2.5){
    float stars = sparkleField(p + vec2(0.0,u_time*0.006), 16.0, 0.13, 0.42);
    float moonGlow = smoothstep(0.58, 0.04, radius);
    vec3 dusk = vec3(0.20,0.22,0.36);
    vec3 warmGlow = vec3(0.95,0.82,0.58);
    color = mix(color, dusk, 0.18);
    color = saturateColor(color, 0.88);
    color += moonGlow*warmGlow*0.10*alpha;
    color += stars*vec3(0.82,0.88,1.0);
    color += seamLine*vec3(0.10,0.13,0.22);
  }

  alpha *= smoothstep(0.58, 0.48, radius);
  alpha = smoothstep(0.62, 0.82, alpha);

  gl_FragColor = vec4(color,alpha);
}`;
function makeStage(canvas){
  const gl = canvas.getContext('webgl',{alpha:true,premultipliedAlpha:false,preserveDrawingBuffer:true});
  function sh(t,src){ const s=gl.createShader(t); gl.shaderSource(s,src); gl.compileShader(s);
    if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) console.error(canvas.id, gl.getShaderInfoLog(s)); return s; }
  const prog=gl.createProgram();
  gl.attachShader(prog,sh(gl.VERTEX_SHADER,VERT));
  gl.attachShader(prog,sh(gl.FRAGMENT_SHADER,FRAG));
  gl.linkProgram(prog); gl.useProgram(prog);
  const buf=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,buf);
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1, 1,-1, -1,1, 1,1]),gl.STATIC_DRAW);
  const loc=gl.getAttribLocation(prog,'p'); gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc,2,gl.FLOAT,false,0,0);
  const U=n=>gl.getUniformLocation(prog,n);
  const tex=gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D,tex);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  let iw=512, ih=512, videoEl=null;
  function setImage(src){
    videoEl=null;   // 静态图取消视频模式
    gl.bindTexture(gl.TEXTURE_2D,tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,src);
    iw=src.width||src.naturalWidth||512; ih=src.height||src.naturalHeight||512;
  }
  // 视频模式：每帧把当前视频帧当纹理上传 —— 视频必须同源，否则跨域污染会让 WebGL 报错崩掉
  function setVideo(v){ videoEl=v; if(v&&v.videoWidth){ iw=v.videoWidth; ih=v.videoHeight; } }
  function clearVideo(){ videoEl=null; }
  function resize(){ const s=canvas.clientWidth; canvas.width=canvas.height=Math.round(s*DPR); }
  function draw(rot, now, shaderOn){
    gl.useProgram(prog); gl.viewport(0,0,canvas.width,canvas.height);
    gl.clearColor(0,0,0,0); gl.clear(gl.COLOR_BUFFER_BIT);
    // 视频模式：上传当前帧（readyState>=2 = 有可用帧）
    if(videoEl && videoEl.readyState>=2){
      gl.bindTexture(gl.TEXTURE_2D,tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
      try{ gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,videoEl);
        iw=videoEl.videoWidth||iw; ih=videoEl.videoHeight||ih; }catch(_){ videoEl=null; }  // 跨域污染等异常：退回静态，不崩
    }
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D,tex); gl.uniform1i(U('u_image'),0);
    gl.uniform2f(U('u_resolution'),canvas.width,canvas.height);
    gl.uniform2f(U('u_image_size'),iw,ih);
    gl.uniform1f(U('u_rotation'),rot);
    gl.uniform1f(U('u_shader_on'),shaderOn);
    gl.uniform1f(U('u_time'),now/1000);
    gl.uniform1f(U('u_filter_mode'),filterMode);
    gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
  }
  return {setImage,setVideo,clearVideo,resize,draw};
}
