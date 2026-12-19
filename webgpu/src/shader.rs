//! Shared WGSL validation for synchronous WebGPU modules and the page's
//! compiler thread. Return diagnostics to the caller that owns the scope.
use crate::res::ShaderRes;

pub(crate) struct ShaderSpec {
    pub label: Option<String>,
    pub code: String,
}

impl ShaderSpec {
    pub fn build(&self, device: &wgpu::Device) -> (ShaderRes, Option<(wgpu::Error, String)>) {
        let create = |code: &str| {
            let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: self.label.as_deref(),
                source: wgpu::ShaderSource::Wgsl(code.into()),
            });
            ShaderRes { module }
        };
        let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let shader = create(&self.code);
        let Some(error) = pollster::block_on(scope.pop()) else {
            return (shader, None);
        };
        // wgpu 31 reports detailed shader diagnostics through the module.
        let info = pollster::block_on(shader.module.get_compilation_info());
        let message = info
            .messages
            .iter()
            .map(|m| m.message.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        if message.contains("Abstract types may only appear in constant expressions") {
            // As with any other validation error, the caller's scope handles
            // a failure of the compatibility retry.
            return (create(&concrete_float_literals(&self.code)), None);
        }
        (shader, Some((error, message)))
    }
}

/// `code` with an `f` suffix on every abstract float literal (`0.5`, `1.`, `.25`, `2e3`), leaving
/// integers, suffixed literals and digits inside identifiers alone.
fn concrete_float_literals(code: &str) -> String {
    let b = code.as_bytes();
    let mut out = String::with_capacity(code.len() + code.len() / 16);
    let ident = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        let starts =
            c.is_ascii_digit() || (c == b'.' && i + 1 < b.len() && b[i + 1].is_ascii_digit());
        if starts && (i == 0 || !(ident(b[i - 1]) || b[i - 1] == b'.')) {
            let start = i;
            let hex = c == b'0' && i + 1 < b.len() && (b[i + 1] == b'x' || b[i + 1] == b'X');
            if hex {
                i += 2;
                while i < b.len()
                    && (b[i].is_ascii_hexdigit() || b[i] == b'.' || b[i] == b'p' || b[i] == b'P')
                {
                    i += 1;
                }
                out.push_str(&code[start..i]);
                continue;
            }
            let mut float = false;
            while i < b.len() && b[i].is_ascii_digit() {
                i += 1;
            }
            if i < b.len() && b[i] == b'.' {
                float = true;
                i += 1;
                while i < b.len() && b[i].is_ascii_digit() {
                    i += 1;
                }
            }
            if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
                let mut j = i + 1;
                if j < b.len() && (b[j] == b'+' || b[j] == b'-') {
                    j += 1;
                }
                if j < b.len() && b[j].is_ascii_digit() {
                    float = true;
                    i = j;
                    while i < b.len() && b[i].is_ascii_digit() {
                        i += 1;
                    }
                }
            }
            out.push_str(&code[start..i]);
            if float && !(i < b.len() && ident(b[i])) {
                out.push('f');
            }
            continue;
        }
        let ch = code[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

#[cfg(test)]
mod literal_tests {
    use super::concrete_float_literals as f;
    #[test]
    fn floats_become_f32_and_the_rest_stays() {
        assert_eq!(
            f("smoothstep( 0.1, 0.9, 1.0 )"),
            "smoothstep( 0.1f, 0.9f, 1.0f )"
        );
        assert_eq!(
            f("let a = 1. + .5 + 2e3 + 3E-2;"),
            "let a = 1.f + .5f + 2e3f + 3E-2f;"
        );
        assert_eq!(
            f("nodeVar3 = vec3<f32>( 0.5h, 1u, 2i, 7 ); x.y1 = tex2D;"),
            "nodeVar3 = vec3<f32>( 0.5h, 1u, 2i, 7 ); x.y1 = tex2D;"
        );
        assert_eq!(
            f("0x1p4 + 0xFF + 1.0f + 中文 1.5"),
            "0x1p4 + 0xFF + 1.0f + 中文 1.5f"
        );
    }
}
