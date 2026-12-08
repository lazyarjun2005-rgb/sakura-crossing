import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { PAL } from './palette.js';

/* ------------------------------------------------------------------ *
 * The 3D-to-2D pipeline.
 *
 *   scene  ->  rtScene (colour + depth texture)
 *          ->  compose pass  : screen-space ink from the depth buffer AND the
 *                              anime colour grade + linear->sRGB, in ONE pass
 *          ->  fxaa pass     : clean up the line work, straight to screen
 *                              (skipped on weak devices: compose goes to screen)
 *
 * Ink and grade used to be two full-screen passes bouncing through a
 * half-float target.  They are per-pixel, so fusing them removes a whole
 * pass and a full-resolution read+write of a 64-bit-per-pixel buffer, which is
 * the bandwidth that hurts integrated GPUs and phones most.
 *
 * Lines come from a *second difference* of linearised depth.  A first
 * difference would smear ink across the road wherever the surface is
 * grazing the camera; the second difference is flat across any planar
 * surface no matter how oblique, so it only fires on real silhouettes and
 * real creases.  Positive curvature (the near side of a silhouette, a
 * convex ridge) inks strongly; negative curvature (inside corners) inks
 * faintly, which mimics the lighter contact lines an animator draws.
 * ------------------------------------------------------------------ */

const INK_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uTexel: { value: new THREE.Vector2() },
    uNear: { value: 0.25 },
    uFar: { value: 600 },
    uInk: { value: new THREE.Color(PAL.ink) },
    uThickness: { value: 1.35 },
    uSens: { value: 0.0042 },
    uConcave: { value: 0.026 },
    uConcaveAmount: { value: 0.42 },
    uFadeStart: { value: 40.0 },
    uFadeEnd: { value: 98.0 },
    uStrength: { value: 1.0 },
    uSkyDepth: { value: 420.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4( position.xy, 0.0, 1.0 );
    }
  `,
  fragmentShader: /* glsl */ `
    #include <packing>
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform vec2 uTexel;
    uniform float uNear, uFar;
    uniform vec3 uInk;
    uniform float uThickness, uSens, uConcave, uConcaveAmount;
    uniform float uFadeStart, uFadeEnd, uStrength, uSkyDepth;
    varying vec2 vUv;

    float linearDepth( vec2 uv ) {
      float d = texture2D( tDepth, uv ).x;
      return -perspectiveDepthToViewZ( d, uNear, uFar );
    }

    void main() {
      vec3 col = texture2D( tDiffuse, vUv ).rgb;

      vec2 t = uTexel * uThickness;
      float dc = linearDepth( vUv );

      if ( dc > uSkyDepth ) {
        // pure sky: nothing to ink
        gl_FragColor = vec4( col, 1.0 );
        return;
      }

      float dl = linearDepth( vUv - vec2( t.x, 0.0 ) );
      float dr = linearDepth( vUv + vec2( t.x, 0.0 ) );
      float du = linearDepth( vUv + vec2( 0.0, t.y ) );
      float dd = linearDepth( vUv - vec2( 0.0, t.y ) );

      // second difference of linear depth, normalised by distance
      float sx = ( dl + dr - 2.0 * dc ) / dc;
      float sy = ( du + dd - 2.0 * dc ) / dc;

      float convex  = max( 0.0,  sx ) + max( 0.0,  sy );
      float concave = max( 0.0, -sx ) + max( 0.0, -sy );

      float edge = smoothstep( uSens * 0.32, uSens, convex );
      edge = max( edge, smoothstep( uConcave, uConcave * 3.4, concave ) * uConcaveAmount );

      // let the background dissolve into the haze instead of getting busy
      edge *= 1.0 - smoothstep( uFadeStart, uFadeEnd, dc );
      edge *= uStrength;

      // ink keeps a whisper of the underlying hue so it never looks pasted on
      vec3 line = mix( uInk, col * 0.42, 0.22 );
      gl_FragColor = vec4( mix( col, line, clamp( edge, 0.0, 1.0 ) ), 1.0 );
    }
  `,
};

const GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uShadowTint: { value: new THREE.Color(0xada8d0) },
    uLightTint: { value: new THREE.Color(0xfff7e8) },
    uSaturation: { value: 1.12 },
    uLift: { value: 0.032 },
    uVignette: { value: 0.15 },
    uWarmth: { value: 0.05 },
  },
  vertexShader: INK_SHADER.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 uShadowTint, uLightTint;
    uniform float uSaturation, uLift, uVignette, uWarmth;
    varying vec2 vUv;

    vec3 linearToSRGB( vec3 c ) {
      return mix( c * 12.92, 1.055 * pow( max( c, vec3( 0.0031308 ) ), vec3( 1.0 / 2.4 ) ) - 0.055,
                  step( 0.0031308, c ) );
    }

    void main() {
      vec3 c = texture2D( tDiffuse, vUv ).rgb;
      float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );

      // split-tone: cool violet in the darks, warm paper white in the lights
      float k = smoothstep( 0.02, 0.55, l );
      c *= mix( uShadowTint, uLightTint, k );

      // gentle overall warmth, like late afternoon light through blossom
      c += vec3( uWarmth, uWarmth * 0.45, 0.0 ) * l * 0.35;

      // keep shadows readable -- never crushed to black
      c = c + uLift * ( 1.0 - k );

      c = mix( vec3( l ), c, uSaturation );

      float r = length( vUv - 0.5 ) * 1.42;
      c *= 1.0 - uVignette * pow( clamp( r, 0.0, 1.0 ), 2.6 );

      gl_FragColor = vec4( linearToSRGB( max( c, vec3( 0.0 ) ) ), 1.0 );
    }
  `,
};

const FXAA_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTexel: { value: new THREE.Vector2() },
  },
  vertexShader: INK_SHADER.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uTexel;
    varying vec2 vUv;

    float luma( vec3 c ) { return dot( c, vec3( 0.299, 0.587, 0.114 ) ); }

    void main() {
      vec3 cM = texture2D( tDiffuse, vUv ).rgb;
      vec3 cNW = texture2D( tDiffuse, vUv + vec2( -uTexel.x, -uTexel.y ) ).rgb;
      vec3 cNE = texture2D( tDiffuse, vUv + vec2(  uTexel.x, -uTexel.y ) ).rgb;
      vec3 cSW = texture2D( tDiffuse, vUv + vec2( -uTexel.x,  uTexel.y ) ).rgb;
      vec3 cSE = texture2D( tDiffuse, vUv + vec2(  uTexel.x,  uTexel.y ) ).rgb;

      float lM = luma( cM ), lNW = luma( cNW ), lNE = luma( cNE ),
            lSW = luma( cSW ), lSE = luma( cSE );
      float lMin = min( lM, min( min( lNW, lNE ), min( lSW, lSE ) ) );
      float lMax = max( lM, max( max( lNW, lNE ), max( lSW, lSE ) ) );

      vec2 dir = vec2(
        -( ( lNW + lNE ) - ( lSW + lSE ) ),
         ( ( lNW + lSW ) - ( lNE + lSE ) )
      );
      float reduce = max( ( lNW + lNE + lSW + lSE ) * 0.25 * 0.18, 1.0 / 128.0 );
      float rcp = 1.0 / ( min( abs( dir.x ), abs( dir.y ) ) + reduce );
      dir = clamp( dir * rcp, vec2( -8.0 ), vec2( 8.0 ) ) * uTexel;

      vec3 rgbA = 0.5 * (
        texture2D( tDiffuse, vUv + dir * ( 1.0 / 3.0 - 0.5 ) ).rgb +
        texture2D( tDiffuse, vUv + dir * ( 2.0 / 3.0 - 0.5 ) ).rgb );
      vec3 rgbB = rgbA * 0.5 + 0.25 * (
        texture2D( tDiffuse, vUv - dir * 0.5 ).rgb +
        texture2D( tDiffuse, vUv + dir * 0.5 ).rgb );

      float lB = luma( rgbB );
      gl_FragColor = vec4( ( lB < lMin || lB > lMax ) ? rgbA : rgbB, 1.0 );
    }
  `,
};


/* Ink + grade fused.  Same maths as INK_SHADER / GRADE_SHADER above. */
const COMPOSE_SHADER = {
  uniforms: {
    ...INK_SHADER.uniforms,
    ...GRADE_SHADER.uniforms,
    uInkOn: { value: 1.0 },
  },
  vertexShader: INK_SHADER.vertexShader,
  fragmentShader: /* glsl */ `
    #include <packing>
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform vec2 uTexel;
    uniform float uNear, uFar;
    uniform vec3 uInk;
    uniform float uThickness, uSens, uConcave, uConcaveAmount;
    uniform float uFadeStart, uFadeEnd, uStrength, uSkyDepth, uInkOn;
    uniform vec3 uShadowTint, uLightTint;
    uniform float uSaturation, uLift, uVignette, uWarmth;
    varying vec2 vUv;

    float linearDepth( vec2 uv ) {
      float d = texture2D( tDepth, uv ).x;
      return -perspectiveDepthToViewZ( d, uNear, uFar );
    }

    vec3 linearToSRGB( vec3 c ) {
      return mix( c * 12.92, 1.055 * pow( max( c, vec3( 0.0031308 ) ), vec3( 1.0 / 2.4 ) ) - 0.055,
                  step( 0.0031308, c ) );
    }

    void main() {
      vec3 col = texture2D( tDiffuse, vUv ).rgb;

      if ( uInkOn > 0.5 ) {
        float dc = linearDepth( vUv );
        // pure sky: nothing to ink (and no reason to read four more depths)
        if ( dc <= uSkyDepth ) {
          vec2 t = uTexel * uThickness;
          float dl = linearDepth( vUv - vec2( t.x, 0.0 ) );
          float dr = linearDepth( vUv + vec2( t.x, 0.0 ) );
          float du = linearDepth( vUv + vec2( 0.0, t.y ) );
          float dd = linearDepth( vUv - vec2( 0.0, t.y ) );

          float sx = ( dl + dr - 2.0 * dc ) / dc;
          float sy = ( du + dd - 2.0 * dc ) / dc;

          float convex  = max( 0.0,  sx ) + max( 0.0,  sy );
          float concave = max( 0.0, -sx ) + max( 0.0, -sy );

          float edge = smoothstep( uSens * 0.32, uSens, convex );
          edge = max( edge, smoothstep( uConcave, uConcave * 3.4, concave ) * uConcaveAmount );
          edge *= 1.0 - smoothstep( uFadeStart, uFadeEnd, dc );
          edge *= uStrength;

          vec3 line = mix( uInk, col * 0.42, 0.22 );
          col = mix( col, line, clamp( edge, 0.0, 1.0 ) );
        }
      }

      vec3 c = col;
      float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
      float k = smoothstep( 0.02, 0.55, l );
      c *= mix( uShadowTint, uLightTint, k );
      c += vec3( uWarmth, uWarmth * 0.45, 0.0 ) * l * 0.35;
      c = c + uLift * ( 1.0 - k );
      c = mix( vec3( l ), c, uSaturation );
      float r = length( vUv - 0.5 ) * 1.42;
      c *= 1.0 - uVignette * pow( clamp( r, 0.0, 1.0 ), 2.6 );

      gl_FragColor = vec4( linearToSRGB( max( c, vec3( 0.0 ) ) ), 1.0 );
    }
  `,
};

function makeQuad(def) {
  const mat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.clone(def.uniforms),
    vertexShader: def.vertexShader,
    fragmentShader: def.fragmentShader,
    depthTest: false,
    depthWrite: false,
  });
  return { quad: new FullScreenQuad(mat), mat };
}

export class Pipeline {
  constructor(renderer, scene, camera, { pixelBudget = 4.6e6, halfFloat = true } = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.pixelBudget = pixelBudget;
    this.size = new THREE.Vector2(1, 1);
    this.forceScale = null;
    this._w = 1;
    this._h = 1;
    this._halfFloat = halfFloat;

    this.rtScene = this._makeSceneTarget(halfFloat);
    /* 8-bit, already sRGB-encoded by the compose pass: only exists when FXAA
     * runs, otherwise compose renders straight to the screen. */
    this.rtB = new THREE.WebGLRenderTarget(2, 2, {
      type: THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      colorSpace: THREE.NoColorSpace,
    });

    this.compose = makeQuad(COMPOSE_SHADER);
    this.fxaa = makeQuad(FXAA_SHADER);
    // kept for API compatibility with callers that poke `pipeline.ink.mat`
    this.ink = this.compose;
    this.grade = this.compose;

    this.compose.mat.uniforms.tDepth.value = this.rtScene.depthTexture;
    this.enabled = { ink: true, grade: true, fxaa: true };
    this.stats = {
      sceneCalls: 0, sceneTris: 0, totalCalls: 0, totalTris: 0, postCalls: 0, postTris: 0,
    };
  }

  _makeSceneTarget(half) {
    const rt = new THREE.WebGLRenderTarget(2, 2, {
      /* Half float keeps highlights above 1.0 and smooth dark ramps; 8-bit is
       * half the bandwidth and is the fallback tier for weak GPUs. */
      type: half ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      colorSpace: THREE.NoColorSpace,
    });
    rt.depthTexture = new THREE.DepthTexture(2, 2);
    rt.depthTexture.format = THREE.DepthFormat;
    rt.depthTexture.type = THREE.UnsignedIntType;
    rt.depthTexture.minFilter = THREE.NearestFilter;
    rt.depthTexture.magFilter = THREE.NearestFilter;
    return rt;
  }

  /** Switch the scene buffer between 16-bit float and 8-bit. Cheap to call repeatedly. */
  setHalfFloat(on) {
    if (on === this._halfFloat) return;
    this._halfFloat = on;
    this.rtScene.dispose();
    this.rtScene.depthTexture?.dispose();
    this.rtScene = this._makeSceneTarget(on);
    this.compose.mat.uniforms.tDepth.value = this.rtScene.depthTexture;
    this.setSize(this._w, this._h, true);
  }

  /** Change the internal resolution scale without touching the window size. */
  setScale(scale) {
    if (this.forceScale === scale) return;
    this.forceScale = scale;
    this.setSize(this._w, this._h);
  }

  /** Resolution scale: supersample a little on low-DPI screens for clean ink. */
  setSize(w, h, force = false) {
    this._w = w;
    this._h = h;
    const dpr = window.devicePixelRatio || 1;
    let scale = this.forceScale || (dpr < 1.5 ? 1.5 : Math.min(dpr, 2));
    if (w * h * scale * scale > this.pixelBudget) {
      scale = Math.max(0.35, Math.sqrt(this.pixelBudget / (w * h)));
    }
    const rw = Math.max(2, Math.floor(w * scale));
    const rh = Math.max(2, Math.floor(h * scale));
    if (!force && this.size.x === rw && this.size.y === rh && this.scale === scale
      && this._cssW === w && this._cssH === h) return;
    this.scale = scale;
    this._cssW = w;
    this._cssH = h;
    this.size.set(rw, rh);

    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, true);

    this.rtScene.setSize(rw, rh);
    this.rtB.setSize(rw, rh);

    const u = this.compose.mat.uniforms;
    u.uTexel.value.set(1 / rw, 1 / rh);
    this.fxaa.mat.uniforms.uTexel.value.set(1 / rw, 1 / rh);
    u.uNear.value = this.camera.near;
    u.uFar.value = this.camera.far;
    // scale ink weight with resolution so lines stay ~2 device px
    u.uThickness.value = 1.05 + 0.55 * Math.max(1, scale);
  }

  render() {
    const r = this.renderer;
    const u = this.compose.mat.uniforms;
    u.uFar.value = this.camera.far;           // planet view widens the frustum
    u.uInkOn.value = this.enabled.ink ? 1.0 : 0.0;

    r.setRenderTarget(this.rtScene);
    r.clear();
    r.render(this.scene, this.camera);

    const sceneCalls = r.info.render.calls;
    const sceneTris = r.info.render.triangles;

    u.tDiffuse.value = this.rtScene.texture;
    if (this.enabled.fxaa) {
      r.setRenderTarget(this.rtB);
      this.compose.quad.render(r);
      this.fxaa.mat.uniforms.tDiffuse.value = this.rtB.texture;
      r.setRenderTarget(null);
      this.fxaa.quad.render(r);
    } else {
      r.setRenderTarget(null);
      this.compose.quad.render(r);
    }
    r.setRenderTarget(null);

    const totalCalls = r.info.render.calls;
    const totalTris = r.info.render.triangles;
    this.stats.sceneCalls = sceneCalls;
    this.stats.sceneTris = sceneTris;
    this.stats.totalCalls = totalCalls;
    this.stats.totalTris = totalTris;
    this.stats.postCalls = totalCalls - sceneCalls;
    this.stats.postTris = totalTris - sceneTris;
  }

  dispose() {
    [this.rtScene, this.rtB].forEach((rt) => rt.dispose());
    [this.compose, this.fxaa].forEach((p) => {
      p.quad.dispose();
      p.mat.dispose();
    });
  }
}
