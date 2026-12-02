use std::fs;

use anyhow::Result;
use uuid::Uuid;

use crate::{auth::hash_password, state::AppState};

const NEON_DRIFT_HTML: &str = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Neon Drift Dodge</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{background:#090915;color:#f1f5f9;font-family:system-ui,sans-serif;overflow:hidden;display:grid;place-items:center;height:100vh}
  canvas{display:block;width:100vw;height:100vh;background:radial-gradient(circle at 50% 40%,#191636 0%,#090915 72%)}
  .hud{position:fixed;top:16px;left:20px;right:20px;display:flex;justify-content:space-between;pointer-events:none;font-weight:700;letter-spacing:.04em}
  .pill{background:rgba(15,15,35,.72);border:1px solid rgba(167,139,250,.35);padding:8px 14px;border-radius:999px;font-size:14px}
  .overlay{position:fixed;inset:0;display:grid;place-items:center;background:rgba(9,9,21,.68);backdrop-filter:blur(6px)}
  .panel{text-align:center;padding:28px 34px;border-radius:20px;background:#151428;border:1px solid rgba(124,58,237,.45);box-shadow:0 24px 60px rgba(0,0,0,.55)}
  h1{font-size:28px;margin-bottom:8px;color:#e2e8f0}
  p{color:#94a3b8;font-size:14px;margin-bottom:18px}
  button{background:linear-gradient(135deg,#7c3aed,#f43f5e);color:#fff;border:0;padding:11px 26px;border-radius:12px;font-weight:700;font-size:15px;cursor:pointer}
  button:hover{filter:brightness(1.1)}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div class="hud"><div class="pill">SCORE <span id="s">0</span></div><div class="pill">BEST <span id="b">0</span></div></div>
<div class="overlay" id="ov"><div class="panel"><h1 id="t">NEON DRIFT</h1><p id="m">移动鼠标或方向键 / WASD 躲避坠落的霓虹陨石</p><button id="btn">开始游戏</button></div></div>
<script>
const c=document.getElementById('c'),x=c.getContext('2d'),sEl=document.getElementById('s'),bEl=document.getElementById('b'),ov=document.getElementById('ov'),btn=document.getElementById('btn'),tEl=document.getElementById('t'),mEl=document.getElementById('m');
let W,H,best=0,running=false,score=0,player,rocks,trail,keys={};
function resize(){W=c.width=innerWidth;H=c.height=innerHeight}
addEventListener('resize',resize);resize();
addEventListener('keydown',e=>keys[e.key.toLowerCase()]=true);
addEventListener('keyup',e=>keys[e.key.toLowerCase()]=false);
c.addEventListener('pointermove',e=>{if(running){player.tx=e.clientX;player.ty=e.clientY}});
function start(){
  running=true;score=0;rocks=[];trail=[];
  player={x:W/2,y:H*0.76,tx:W/2,ty:H*0.76,r:13};
  ov.style.display='none';
}
btn.onclick=start;
function loop(){
  requestAnimationFrame(loop);
  x.fillStyle='rgba(9,9,21,0.28)';x.fillRect(0,0,W,H);
  if(!running)return;
  const spd=7;
  if(keys['a']||keys['arrowleft'])player.tx-=spd;
  if(keys['d']||keys['arrowright'])player.tx+=spd;
  if(keys['w']||keys['arrowup'])player.ty-=spd;
  if(keys['s']||keys['arrowdown'])player.ty+=spd;
  player.tx=Math.max(18,Math.min(W-18,player.tx));
  player.ty=Math.max(18,Math.min(H-18,player.ty));
  player.x+=(player.tx-player.x)*0.22;
  player.y+=(player.ty-player.y)*0.22;
  trail.push({x:player.x,y:player.y});if(trail.length>18)trail.shift();
  if(Math.random()<0.055+score*0.00004){
    const r=10+Math.random()*18;
    rocks.push({x:Math.random()*W,y:-r,vx:(Math.random()-.5)*2.2,vy:2.6+Math.random()*3.4+score*0.003,r,h:335+Math.random()*35});
  }
  for(let i=0;i<trail.length;i++){
    const p=trail[i],a=i/trail.length;
    x.beginPath();x.arc(p.x,p.y,player.r*a,0,Math.PI*2);
    x.fillStyle=`rgba(124,58,237,${a*0.45})`;x.fill();
  }
  x.beginPath();x.arc(player.x,player.y,player.r,0,Math.PI*2);
  x.fillStyle='#a78bfa';x.shadowColor='#7c3aed';x.shadowBlur=18;x.fill();x.shadowBlur=0;
  for(let i=rocks.length-1;i>=0;i--){
    const o=rocks[i];o.x+=o.vx;o.y+=o.vy;
    x.beginPath();x.arc(o.x,o.y,o.r,0,Math.PI*2);
    x.fillStyle=`hsl(${o.h},90%,60%)`;x.fill();
    if(Math.hypot(o.x-player.x,o.y-player.y)<o.r+player.r-3){
      running=false;best=Math.max(best,Math.floor(score));bEl.textContent=best;
      tEl.textContent='GAME OVER';mEl.textContent=`本次得分 ${Math.floor(score)} · 最高 ${best}`;
      btn.textContent='再来一局';ov.style.display='grid';
    }
    if(o.y>H+40)rocks.splice(i,1);
  }
  score+=0.25;sEl.textContent=Math.floor(score);
}
loop();
</script>
</body>
</html>"#;

const ORBITAL_PULSE_HTML: &str = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Orbital Pulse</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{background:#0b0b19;color:#f1f5f9;font-family:system-ui,sans-serif;height:100vh;display:grid;place-items:center;overflow:hidden;user-select:none}
  canvas{width:100vw;height:100vh;display:block}
  .tip{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:rgba(21,20,40,.85);border:1px solid rgba(167,139,250,.3);padding:8px 16px;border-radius:999px;font-size:13px;color:#cbd5e1}
  .score{position:fixed;top:18px;left:50%;transform:translateX(-50%);font-size:28px;font-weight:800;letter-spacing:.08em;color:#f8fafc}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div class="score" id="sc">0</div>
<div class="tip">空格 / 点击屏幕：当光点进入高亮弧段时按下</div>
<script>
const c=document.getElementById('c'),x=c.getContext('2d'),sc=document.getElementById('sc');
let W,H,ang=0,dir=1,speed=0.042,target=1.2,span=0.58,score=0,flash=0;
function resize(){W=c.width=innerWidth;H=c.height=innerHeight}
addEventListener('resize',resize);resize();
function norm(a){return ((a%(Math.PI*2))+Math.PI*2)%(Math.PI*2)}
function hit(){
  const d=Math.abs(Math.atan2(Math.sin(ang-target),Math.cos(ang-target)));
  if(d<=span/2){
    score++;sc.textContent=score;dir*=-1;
    speed=Math.min(0.11,0.042+score*0.0022);
    span=Math.max(0.24,0.58-score*0.01);
    target=norm(target+1.4+Math.random()*3.2);flash=1;
  }else{
    score=0;sc.textContent='0';speed=0.042;span=0.58;flash=-1;
  }
}
addEventListener('keydown',e=>{if(e.code==='Space'){e.preventDefault();hit()}});
c.addEventListener('pointerdown',hit);
function loop(){
  requestAnimationFrame(loop);
  x.fillStyle='#0b0b19';x.fillRect(0,0,W,H);
  const cx=W/2,cy=H/2,R=Math.min(W,H)*0.27;
  ang=norm(ang+speed*dir);
  if(flash>0)flash=Math.max(0,flash-0.06);
  if(flash<0)flash=Math.min(0,flash+0.06);
  x.beginPath();x.arc(cx,cy,R,0,Math.PI*2);x.strokeStyle='rgba(148,163,184,0.22)';x.lineWidth=18;x.stroke();
  x.beginPath();x.arc(cx,cy,R,target-span/2,target+span/2);
  x.strokeStyle=flash<0?'#ef4444':(flash>0?'#10b981':'#f43f5e');x.lineWidth=20;x.lineCap='round';x.stroke();
  const px=cx+Math.cos(ang)*R,py=cy+Math.sin(ang)*R;
  x.beginPath();x.arc(px,py,14,0,Math.PI*2);x.fillStyle='#a78bfa';x.shadowColor='#7c3aed';x.shadowBlur=22;x.fill();x.shadowBlur=0;
}
loop();
</script>
</body>
</html>"#;

/// Seeds 2 playable starter single-HTML games on a brand-new empty database.
pub async fn seed_if_empty(state: &AppState) -> Result<()> {
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games")
        .fetch_one(&state.db)
        .await?;
    if count > 0 {
        return Ok(());
    }

    let studio_id = Uuid::new_v4();
    let pw_hash = hash_password(Uuid::new_v4().to_string())
        .await
        .map_err(|e| anyhow::anyhow!("{e}"))?;

    let author_id: Uuid = sqlx::query_scalar(
        "INSERT INTO users (id, username, display_name, password_hash, bio, avatar_hue)
         VALUES ($1, 'arcade_studio', 'Arcade Studio', $2, '内置示例作品作者 · 欢迎注册并上传你的单 HTML 或多文件 ZIP 网页游戏！', 268)
         ON CONFLICT (username) DO UPDATE SET username = EXCLUDED.username
         RETURNING id",
    )
    .bind(studio_id)
    .bind(&pw_hash)
    .fetch_one(&state.db)
    .await?;

    let demos = [
        (
            "neon-drift",
            "Neon Drift · 霓虹漂移",
            "单 HTML 霓虹弹幕躲避街机游戏，支持鼠标与 WASD 操作。",
            "一个零依赖的单文件 HTML5 Canvas 街机小游戏示例。拖动鼠标或按下 WASD/方向键，在不断加速的霓虹陨石雨中刷新你的最高分。",
            "arcade",
            vec!["canvas", "single-html", "arcade", "neon"],
            NEON_DRIFT_HTML,
        ),
        (
            "orbital-pulse",
            "Orbital Pulse · 轨道节拍",
            "极简节奏判定挑战：光点掠过高亮弧段时精准按下空格或点击。",
            "单文件极简节奏反应游戏，每次命中后轨道反转并逐步加速，高亮区域同步收窄，测试你的手眼极限。",
            "rhythm",
            vec!["rhythm", "minimal", "single-html", "casual"],
            ORBITAL_PULSE_HTML,
        ),
    ];

    for (slug, title, summary, desc, cat, tags, html) in demos {
        let game_id = Uuid::new_v4();
        let game_dir = state.games_dir().join(game_id.to_string());
        fs::create_dir_all(&game_dir)?;
        fs::write(game_dir.join("index.html"), html.as_bytes())?;

        sqlx::query(
            "INSERT INTO games (id, bundle_id, slug, author_id, title, summary, description, kind, category, tags, entry_file, file_size_bytes)
             VALUES ($1, $1, $2, $3, $4, $5, $6, 'single_html', $7, $8, 'index.html', $9)
             ON CONFLICT (slug) DO NOTHING",
        )
        .bind(game_id)
        .bind(slug)
        .bind(author_id)
        .bind(title)
        .bind(summary)
        .bind(desc)
        .bind(cat)
        .bind(&tags)
        .bind(html.len() as i64)
        .execute(&state.db)
        .await?;
    }

    tracing::info!("seeded 2 starter single-HTML games");
    Ok(())
}
