shader_type spatial;
// Roca y madera abandonadas: texturas horneadas en Blender, con relieve por mapa de altura y manchas grandes en coordenadas del mundo.
// Lo instala materiales.py en res://assets/materials/. Las UV de las piezas van en metros.

uniform sampler2D mapa_color : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D mapa_normal : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D mapa_orm : hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D mapa_altura : hint_default_white, filter_linear_mipmap, repeat_enable;
uniform sampler2D manchas : hint_default_black, filter_linear_mipmap, repeat_enable;

uniform vec2 metros = vec2(2.0, 2.0);
uniform float fondo = 0.016;
uniform vec4 tinte : source_color = vec4(1.0);
uniform float normal_fuerza : hint_range(0.0, 2.0) = 1.0;
uniform float relieve : hint_range(0.0, 2.0) = 1.0;
uniform float relieve_alcance : hint_range(0.0, 40.0) = 12.0;
uniform float oclusion : hint_range(0.0, 1.0) = 1.0;
uniform float intemperie : hint_range(0.0, 1.0) = 0.6;

varying vec3 mundo;
varying vec3 normal_mundo;

void vertex() {
	mundo = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	normal_mundo = normalize(MODEL_NORMAL_MATRIX * NORMAL);
}

// Avanza por el mapa de altura hasta encontrar la superficie. `rayo`: lo que se mueve la UV al bajar todo el fondo.
vec2 hundir(vec2 uv, vec2 rayo) {
	const int CAPAS = 16;
	float capa = 0.0;
	float antes = 0.0;
	for (int i = 0; i < CAPAS; i++) {
		float hay = (1.0 - textureLod(mapa_altura, uv - rayo * capa, 0.0).r) - capa;
		if (hay <= 0.0) {
			float t = antes / max(antes - hay, 0.0001);
			return uv - rayo * (capa - (1.0 - t) / float(CAPAS));
		}
		antes = hay;
		capa += 1.0 / float(CAPAS);
	}
	return uv - rayo;
}

void fragment() {
	vec2 uv = UV / metros;
	float cerca = relieve * (1.0 - smoothstep(relieve_alcance * 0.5, max(relieve_alcance, 0.01), length(VERTEX)));
	if (cerca > 0.01) {
		vec3 vista = vec3(dot(VIEW, TANGENT), -dot(VIEW, BINORMAL), dot(VIEW, NORMAL));
		uv = hundir(uv, vista.xy / max(vista.z, 0.3) * fondo * cerca / metros);
	}
	vec3 orm = texture(mapa_orm, uv).rgb;
	vec3 n = abs(normal_mundo);
	vec2 plano = n.y > 0.7 ? mundo.xz : vec2(n.x > n.z ? mundo.z : mundo.x, mundo.y);
	float mancha = smoothstep(0.45, 0.85, texture(manchas, plano / 11.0).r);
	float chorro = n.y > 0.7 ? 0.0 : smoothstep(0.50, 0.85, texture(manchas, plano / vec2(7.0, 9.0)).g);
	ALBEDO = texture(mapa_color, uv).rgb * COLOR.rgb * tinte.rgb * (1.0 - intemperie * clamp(mancha * 0.6 + chorro * 0.6, 0.0, 0.85));
	ROUGHNESS = orm.g;
	SPECULAR = 0.35;
	AO = mix(1.0, orm.r, oclusion);
	AO_LIGHT_AFFECT = 0.4;
	NORMAL_MAP = texture(mapa_normal, uv).rgb;
	NORMAL_MAP_DEPTH = normal_fuerza;
}
