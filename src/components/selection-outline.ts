import { BackSide, Color, ShaderMaterial, Vector2 } from 'three';

/** An inverted hull with a constant 1.6 pixel expansion in clip space.
 * All selected parts share the same program, uniforms and drawing buffer size. */
export function selectionOutline() {
  return new ShaderMaterial({
    side: BackSide,
    toneMapped: false,
    uniforms: { size: { value: new Vector2() }, ink: { value: new Color('#ff862e') } },
    vertexShader: `
      uniform vec2 size;
      void main() {
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vec2 n = (projectionMatrix * modelViewMatrix * vec4(normal, 0.0)).xy;
        p.xy += normalize(n) * 1.6 / size * p.w * 2.0;
        gl_Position = p;
      }
    `,
    fragmentShader: `
      uniform vec3 ink;
      void main() {
        gl_FragColor = vec4(ink, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}
