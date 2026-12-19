//! Refit eligibility for the hybrid position kernel. Updating a BLAS must
//! preserve triangle activity. A NaN vertex can change that even when the
//! index buffer and every descriptor stay unchanged.
//!
//! Analyze only the generated position function, once per pipeline. Its
//! caller supplies ordinary or instanced (unskinned, unmorphed) vertices
//! and checks the magnitude of the actual f32 uploads against this limit.
use wgpu::naga::{
    self, BinaryOperator as Bin, Expression as E, Function, Handle, Literal, MathFunction as Math,
    Module, Statement, TypeInner, UnaryOperator,
};

/// Zero means the existing full-build path. Coarse tiers keep shader setup
/// cheap and leave ample headroom for rounding in intermediate expressions.
pub(crate) fn input_limit(shader: &str) -> f64 {
    let Ok(module) = naga::front::wgsl::parse_str(shader) else {
        return 0.0;
    };
    let Some((_, f)) = module
        .functions
        .iter()
        .find(|(_, f)| f.name.as_deref() == Some("position"))
    else {
        return 0.0;
    };
    let Some((last, _)) = f.expressions.iter().last() else {
        return 0.0;
    };
    let context =
        naga::proc::ResolveContext::with_locals(&module, &f.local_variables, &f.arguments);
    let mut types = naga::front::Typifier::new();
    if types.grow(last, &f.expressions, &context).is_err() {
        return 0.0;
    }
    let mut bounds = vec![0.0; f.expressions.len()];
    [30, 20, 16, 14, 12, 10, 8, 0]
        .into_iter()
        .map(|k| 2.0f64.powi(k))
        .find(|&limit| bounded(&module, f, &types, limit, &mut bounds).is_some())
        .unwrap_or(0.0)
}

fn field<'a>(module: &'a Module, f: &Function, h: Handle<E>) -> Option<&'a str> {
    let E::AccessIndex { base, index } = f.expressions[h] else {
        return None;
    };
    if !matches!(f.expressions[base], E::FunctionArgument(0)) {
        return None;
    }
    let TypeInner::Struct { members, .. } = &module.types[f.arguments.first()?.ty].inner else {
        return None;
    };
    members.get(index as usize)?.name.as_deref()
}

// One percent headroom per arithmetic operation, plus spare exponent bits.
const GUARD: f64 = 1.01;
const MAX: f64 = (1u128 << 120) as f64;

fn constant(f: &Function, h: Handle<E>) -> Option<f64> {
    match f.expressions[h] {
        E::Literal(Literal::F32(v)) => Some(v.into()),
        _ => None,
    }
}

fn divisor(f: &Function, h: Handle<E>) -> Option<f64> {
    let h = match f.expressions[h] {
        E::Splat { value, .. } => value,
        _ => h,
    };
    // A uniform alone can cross zero. A positive floor or negative
    // ceiling protects every component independently of the uniform.
    let lower = match f.expressions[h] {
        E::Math {
            fun,
            arg,
            arg1: Some(rhs),
            ..
        } if matches!(fun, Math::Max | Math::Min) => {
            let c = constant(f, rhs).or_else(|| constant(f, arg))?;
            if fun == Math::Max { c } else { -c }
        }
        _ => constant(f, h)?.abs(),
    };
    (lower >= f64::from(f32::MIN_POSITIVE)).then_some(lower)
}

// Two smoothstep edges may move together. Require a positive gap even
// after rounding both endpoint additions and their difference.
fn edge_gap(f: &Function, lo: Handle<E>, hi: Handle<E>, magnitude: f64) -> Option<f64> {
    let offset = |h: Handle<E>| match f.expressions[h] {
        E::Binary {
            op: Bin::Add,
            left,
            right,
        } => Some((Some(left), constant(f, right)?)),
        _ => Some((None, constant(f, h)?)),
    };
    let (a, x) = offset(lo)?;
    let (b, y) = offset(hi)?;
    let gap = y - x - 4.0 * f64::from(f32::EPSILON) * magnitude;
    (a == b && gap >= f64::from(f32::MIN_POSITIVE)).then_some(gap)
}

fn nonpositive(f: &Function, h: Handle<E>) -> bool {
    let E::Unary {
        op: UnaryOperator::Negate,
        expr,
    } = f.expressions[h]
    else {
        return false;
    };
    match f.expressions[expr] {
        E::Binary {
            op: Bin::Multiply,
            left,
            right,
        } => left == right,
        E::Math {
            fun: Math::Abs | Math::Length,
            ..
        } => true,
        _ => false,
    }
}

fn bounded(
    module: &Module,
    f: &Function,
    types: &naga::front::Typifier,
    limit: f64,
    bounds: &mut [f64],
) -> Option<()> {
    // The wrapper initializes p, assigns a straight-line expression, then
    // returns p. Exclude calls, branches, side effects and mutable inputs.
    let mut output = None;
    for stmt in f.body.iter() {
        match *stmt {
            Statement::Emit(_) => {}
            Statement::Store { pointer, .. }
                if matches!(f.expressions[pointer], E::LocalVariable(_)) => {}
            Statement::Return { value: Some(h) } => output = Some(h),
            _ => return None,
        }
    }
    let output = output?;
    let name = |h: Handle<naga::GlobalVariable>| module.global_variables[h].name.as_deref();
    for (h, expr) in f.expressions.iter() {
        let b = |arg: Handle<E>| bounds[arg.index()];
        // Absolute componentwise bounds. Only matrix products require
        // summing up to four terms. Componentwise products do not.
        let matrix = |x| matches!(types.get(x, &module.types), TypeInner::Matrix { .. });
        let bound = match *expr {
            E::Literal(Literal::F32(x)) => f64::from(x.abs()),
            E::Literal(Literal::I32(x)) => f64::from(x).abs(),
            E::Literal(Literal::U32(x)) => f64::from(x),
            E::ZeroValue(_) | E::FunctionArgument(0) | E::LocalVariable(_) => 0.0,
            E::GlobalVariable(g) if matches!(name(g), Some("source" | "placement" | "motion")) => {
                limit
            }
            E::AccessIndex { base, .. }
                if matches!(f.expressions[base], E::FunctionArgument(0)) =>
            {
                match field(module, f, h)? {
                    "p" => 4.0 * GUARD * limit * limit, // instance matrix * vec4(local, 1)
                    "uv" => 2.0 * (1.0 + limit),
                    "time" | "restP" | "restN" => limit,
                    "copy" | "id" => 4294967296.0,
                    _ => return None,
                }
            }
            E::Access { base, index } => {
                let E::GlobalVariable(g) = f.expressions[base] else {
                    return None;
                };
                match (name(g)?, field(module, f, index)?) {
                    ("source", "id") | ("placement", "copy") => limit,
                    _ => return None,
                }
            }
            E::Load { pointer } if matches!(f.expressions[pointer], E::LocalVariable(_)) => {
                if h != output {
                    return None;
                }
                // Every value stored to a local is checked independently.
                0.0
            }
            E::Load { pointer } => b(pointer),
            E::AccessIndex { base, .. } => match f.expressions[base] {
                E::LocalVariable(_) => return None,
                E::GlobalVariable(g) if name(g) != Some("motion") => return None,
                _ => b(base),
            },
            E::Swizzle { vector, .. } => b(vector),
            E::Splat { value, .. } => b(value),
            E::Compose { ref components, .. } => {
                components.iter().map(|&x| b(x)).fold(0.0, f64::max)
            }
            E::As { expr, target } if target == naga::Scalar::F32 => b(expr).max(4294967296.0),
            E::Unary {
                op: UnaryOperator::Negate,
                expr,
            } => b(expr),
            E::Binary { op, left, right } => match op {
                Bin::Add | Bin::Subtract => GUARD * (b(left) + b(right)),
                Bin::Multiply => {
                    let terms = if matrix(left) || matrix(right) {
                        4.0
                    } else {
                        1.0
                    };
                    GUARD * terms * b(left) * b(right)
                }
                Bin::Divide => GUARD * b(left) / divisor(f, right)?,
                _ => return None,
            },
            E::Math {
                fun,
                arg,
                arg1,
                arg2,
                ..
            } => match fun {
                Math::Sin | Math::Cos | Math::Fract => GUARD,
                Math::Dot => 4.0 * GUARD * b(arg) * b(arg1?),
                Math::Length if 4.0 * GUARD * b(arg) * b(arg) <= MAX => 4.0 * b(arg),
                Math::Exp if nonpositive(f, arg) => GUARD,
                Math::SmoothStep => {
                    let gap = edge_gap(f, arg, arg1?, b(arg) + b(arg1?))?;
                    if 4.0 * (b(arg) + b(arg2?)) / gap > MAX {
                        return None;
                    }
                    GUARD
                }
                Math::Abs => b(arg),
                Math::Min | Math::Max => b(arg).max(b(arg1?)),
                Math::Mix => 4.0 * GUARD * (b(arg) + b(arg1?)) * (1.0 + b(arg2?)),
                _ => return None,
            },
            _ => return None,
        };
        if !bound.is_finite() || bound > MAX {
            return None;
        }
        bounds[h.index()] = bound.max(f64::from(f32::MIN_POSITIVE));
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limit(code: &str) -> f64 {
        let shader = format!(
            r#"
            struct VertIn {{ p: vec3f, n: vec3f, time: f32, id: u32, copy: u32 }}
            struct Source {{ extra: array<vec4f, 2> }}
            struct Motion {{ params: array<vec4f,8> }}
            @group(0) @binding(0) var<storage,read> source: array<Source>;
            @group(0) @binding(1) var<storage,read> placement: array<Source>;
            @group(0) @binding(2) var<uniform> motion: Motion;
            fn helper(p: vec3f) -> vec3f {{ return p; }}
            fn position(i: VertIn) -> vec3f {{
                var p = i.p;
                let vert = i;
                {code}
                return p;
            }}"#
        );
        naga::front::wgsl::parse_str(&shader).unwrap();
        input_limit(&shader)
    }

    #[test]
    fn bounded_instance_motion() {
        assert!(
            limit(
                "
            let a = source[vert.id].extra[0u].xy;
            let t = vert.time + placement[vert.copy].extra[0u].z + f32(vert.copy);
            p = vert.p + vec3f(sin(t), cos(t), sin(t + a.x)) * a.y * motion.params[0u].x;
        "
            ) >= 65536.0
        );
        assert!(limit("p = mix(vert.p, vec3f(0.0), abs(vert.time));") > 0.0);
    }

    #[test]
    fn protect_intermediate_values_even_inside_bounded_functions() {
        let smaller = limit("p = sin(vert.p * vert.p * vert.p);");
        assert!(smaller > 0.0 && smaller < limit("p = sin(vert.p);"));
        assert_eq!(limit("p = sin(vert.p * 1e37);"), 0.0);
    }

    #[test]
    fn guarded_division_and_falloff() {
        assert!(
            limit(
                "
            let v = vert.p - motion.params[0].xyz;
            let u = dot(v, motion.params[1].xyz) / 3.5;
            let offset = vert.time * 2.0;
            let weight = smoothstep(offset + 1.0, offset + 4.0, u) * exp(-(u * u));
            p = vert.p + weight * (v / vec3f(max(length(v), 0.01)));
        "
            ) >= 4096.0
        );
        for code in [
            "p = vert.p / max(vert.time, 0.0);",
            "p = vert.p / min(vert.time, 0.1);",
            "p = vert.p / 1e-40;",
            "p = exp(vert.p);",
            "p = vec3f(smoothstep(vert.time, 2.0, vert.p.x));",
            "p = vec3f(smoothstep(vert.time + 1.0, vert.time + 1.0, vert.p.x));",
        ] {
            assert_eq!(limit(code), 0.0, "{code}");
        }
    }

    #[test]
    fn reject_unknown_inputs_and_unbounded_math() {
        for code in [
            "p = vert.n;",
            "p = vert.p / vert.time;",
            "p = normalize(vert.p);",
            "p = vec3f(bitcast<f32>(vert.id));",
            "p = source[vert.copy].extra[0].xyz;",
            "p = helper(vert.p);",
            "if (vert.time < 0.0) { p = vert.p; }",
            "p = p * p;",
            "p = vec3f(p.x);",
            "p = source[99u].extra[0u].xyz;",
        ] {
            assert_eq!(limit(code), 0.0, "{code}");
        }
        assert_eq!(input_limit("invalid"), 0.0);
    }
}
